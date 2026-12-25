-- Existing TimeWorks project: run once after shift_schedules_upgrade.sql.
-- Review and back up the dedicated project. Existing employee and attendance data are retained.
begin;
do $$
begin
  if not exists(select 1 from information_schema.columns
    where table_schema='public' and table_name='profiles' and column_name='shift_start') then
    raise exception 'Install shift_schedules_upgrade.sql before this upgrade';
  end if;
end $$;

-- Persist department names and default schedules separately from employees.
-- Existing department names come from profiles; registration is optional until saved.
create table private.department_settings (
  name text primary key check (name=trim(name) and char_length(name) between 1 and 80
    and name<>'__new_department__'),
  shift_start time without time zone not null,
  shift_end time without time zone not null,
  break_minutes integer not null,
  updated_at timestamptz not null default clock_timestamp(),
  constraint department_valid_schedule check (
    shift_start<time '24:00' and shift_end<time '24:00' and shift_start<>shift_end
    and extract(second from shift_start)=0 and extract(second from shift_end)=0
    and break_minutes between 0 and mod((extract(epoch from (shift_end-shift_start))::integer/60+1440),1440)
  )
);
alter table private.department_settings enable row level security;
revoke all on private.department_settings from public,anon,authenticated;

create function public.list_department_settings()
returns jsonb language plpgsql security definer set search_path=''
as $$
begin
  if auth.uid() is null or not private.is_admin() then raise exception 'Administrator required'; end if;
  return coalesce((select jsonb_agg(to_jsonb(d) order by d.name) from private.department_settings d),'[]'::jsonb);
end; $$;

-- Create an empty department or edit a department derived from profiles/registry.
-- Rename all assigned profiles atomically; applying hours to active staff is optional.
-- Do not modify historical attendance records.
create function public.save_department_settings(
  p_previous text,p_name text,p_start time without time zone,p_end time without time zone,
  p_break integer,p_apply boolean)
returns integer language plpgsql security definer set search_path=''
as $$
declare v_name text:=trim(p_name); v_count integer:=0;
begin
  if auth.uid() is null or not private.is_admin() then raise exception 'Administrator required'; end if;
  if v_name is null or char_length(v_name) not between 1 and 80 or v_name='__new_department__' then
    raise exception 'Enter a department name (1–80 characters)';
  end if;
  if p_apply is null then raise exception 'Specify whether to apply the schedule'; end if;
  -- Short, serialized administration transaction: prevent concurrent profile edits
  -- from adding members to a department between the duplicate check and rename.
  lock table public.profiles in share row exclusive mode;
  lock table private.department_settings in share row exclusive mode;
  if p_previous is not null and not exists(select 1 from public.profiles where department=p_previous)
    and not exists(select 1 from private.department_settings where name=p_previous) then
    raise exception 'This department changed. Refresh and try again';
  end if;
  if exists (
    select 1 from (
      select department as name from public.profiles
      union select name from private.department_settings
    ) d where lower(d.name)=lower(v_name) and d.name is distinct from p_previous
  ) then raise exception 'Department name already exists'; end if;
  if p_previous is not null and p_previous<>v_name then
    update public.profiles set department=v_name,updated_at=clock_timestamp()
      where department=p_previous;
    delete from private.department_settings where name=p_previous;
  end if;
  insert into private.department_settings(name,shift_start,shift_end,break_minutes)
    values(v_name,p_start,p_end,p_break)
    on conflict(name) do update set shift_start=excluded.shift_start,shift_end=excluded.shift_end,
      break_minutes=excluded.break_minutes,updated_at=clock_timestamp();
  if p_apply and p_previous is not null then
    update public.profiles set shift_start=p_start,shift_end=p_end,break_minutes=p_break,
      updated_at=clock_timestamp() where department=v_name and active;
    get diagnostics v_count=row_count;
  end if;
  return v_count;
end; $$;
revoke all on function public.list_department_settings(),public.save_department_settings(text,text,time,time,integer,boolean)
  from public,anon,authenticated;
grant execute on function public.list_department_settings(),public.save_department_settings(text,text,time,time,integer,boolean)
  to authenticated;

commit;
