-- Existing TimeWorks project: apply once after cloud_face_enrollment_upgrade.sql.
-- Back up and review the dedicated project. No existing attendance is rewritten.
begin;
do $$
begin
  if to_regclass('private.face_enrollments') is null then
    raise exception 'Install cloud_face_enrollment_upgrade.sql before this upgrade';
  end if;
end $$;

-- Employee schedules and immutable schedule-at-Time-In snapshots.
-- Existing records remain NULL: their actual historical schedule is unknown.
alter table public.profiles
  add column shift_start time without time zone not null default '08:00',
  add column shift_end time without time zone not null default '17:00',
  add column break_minutes integer not null default 60,
  add constraint profiles_valid_schedule check (
    shift_start < time '24:00' and shift_end < time '24:00'
    and shift_start <> shift_end
    and extract(second from shift_start)=0 and extract(second from shift_end)=0
    and break_minutes between 0 and mod((extract(epoch from (shift_end-shift_start))::integer/60+1440),1440)
  );
-- Preserve the previous default for existing profiles; new profiles default to office hours.
alter table public.profiles alter column shift_start set default '08:30';
alter table public.profiles alter column shift_end set default '17:30';

alter table public.attendance
  add column shift_start time without time zone,
  add column shift_end time without time zone,
  add column break_minutes integer,
  add constraint attendance_valid_schedule check (
    (shift_start is null and shift_end is null and break_minutes is null)
    or (shift_start is not null and shift_end is not null and break_minutes is not null
      and shift_start < time '24:00' and shift_end < time '24:00'
      and shift_start <> shift_end
      and extract(second from shift_start)=0 and extract(second from shift_end)=0
      and break_minutes between 0 and mod((extract(epoch from (shift_end-shift_start))::integer/60+1440),1440))
  );

-- The existing punch RPC locks the profile at Time In. The trigger records the
-- schedule from that profile in the same transaction; Time Out never changes it.
create function private.capture_attendance_schedule()
returns trigger language plpgsql security invoker set search_path=''
as $$
begin
  select p.shift_start,p.shift_end,p.break_minutes
    into new.shift_start,new.shift_end,new.break_minutes
    from public.profiles p where p.id=new.user_id for share;
  if not found then raise exception 'Employee schedule not found'; end if;
  return new;
end; $$;
revoke all on function private.capture_attendance_schedule() from public,anon,authenticated;
create trigger capture_attendance_schedule before insert on public.attendance
for each row execute function private.capture_attendance_schedule();

-- These controlled wrappers preserve the existing create/update validation
-- and save the schedule atomically with employee details. The underlying
-- profile table remains read-only to all authenticated API clients.
create function public.create_employee_with_schedule(
  p_id uuid,p_code text,p_name text,p_department text,p_rate numeric,p_active boolean,
  p_start time without time zone,p_end time without time zone,p_break integer)
returns public.profiles language plpgsql security definer set search_path=''
as $$
declare v_row public.profiles%rowtype;
begin
  if auth.uid() is null or not private.is_admin() then raise exception 'Administrator required'; end if;
  perform public.create_employee(p_id,p_code,p_name,p_department,p_rate,p_active);
  update public.profiles set shift_start=p_start,shift_end=p_end,break_minutes=p_break
    where id=p_id returning * into v_row;
  return v_row;
end; $$;

create function public.update_employee_with_schedule(
  p_id uuid,p_code text,p_name text,p_department text,p_rate numeric,p_active boolean,
  p_start time without time zone,p_end time without time zone,p_break integer)
returns public.profiles language plpgsql security definer set search_path=''
as $$
declare v_row public.profiles%rowtype;
begin
  if auth.uid() is null or not private.is_admin() then raise exception 'Administrator required'; end if;
  perform public.update_employee(p_id,p_code,p_name,p_department,p_rate,p_active);
  update public.profiles set shift_start=p_start,shift_end=p_end,break_minutes=p_break
    where id=p_id returning * into v_row;
  return v_row;
end; $$;

create function public.set_department_schedule(
  p_department text,p_start time without time zone,p_end time without time zone,p_break integer)
returns integer language plpgsql security definer set search_path=''
as $$
declare v_count integer;
begin
  if auth.uid() is null or not private.is_admin() then raise exception 'Administrator required'; end if;
  if p_department is null or trim(p_department)='' then raise exception 'Department required'; end if;
  update public.profiles set shift_start=p_start,shift_end=p_end,break_minutes=p_break,
    updated_at=clock_timestamp() where department=p_department and active;
  get diagnostics v_count=row_count;
  if v_count=0 then raise exception 'No active employees in this department'; end if;
  return v_count;
end; $$;

revoke all on function public.create_employee_with_schedule(uuid,text,text,text,numeric,boolean,time,time,integer),
  public.update_employee_with_schedule(uuid,text,text,text,numeric,boolean,time,time,integer),
  public.set_department_schedule(text,time,time,integer) from public,anon,authenticated;
grant execute on function public.create_employee_with_schedule(uuid,text,text,text,numeric,boolean,time,time,integer),
  public.update_employee_with_schedule(uuid,text,text,text,numeric,boolean,time,time,integer),
  public.set_department_schedule(text,time,time,integer) to authenticated;

commit;
