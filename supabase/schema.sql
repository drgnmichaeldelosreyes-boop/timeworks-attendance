-- TimeWorks: run once in a NEW Supabase project with SQL Editor.
-- One company per project. No public sign-up or biometric storage.
begin;

create schema if not exists private;
revoke all on schema private from public;
grant usage on schema private to authenticated;

create table public.profiles (
  id uuid primary key references auth.users(id) on delete restrict,
  employee_code text not null check (char_length(trim(employee_code)) between 1 and 30),
  full_name text not null check (char_length(trim(full_name)) between 1 and 100),
  department text not null check (char_length(trim(department)) between 1 and 80),
  hourly_rate numeric(10,2) not null check (hourly_rate between 0 and 100000),
  role text not null default 'employee' check (role in ('admin','employee')),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index profiles_code_unique on public.profiles(lower(employee_code));

create table public.attendance (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete restrict,
  time_in timestamptz not null,
  time_out timestamptz,
  -- Historical pay rate recorded at clock-in, not current profile rate.
  hourly_rate numeric(10,2) not null check (hourly_rate between 0 and 100000),
  in_method text not null check (in_method in ('manual','local_face')),
  out_method text check (out_method in ('manual','local_face')),
  status text not null default 'pending' check (status in ('pending','approved','rejected')),
  reviewed_by uuid references public.profiles(id) on delete restrict,
  reviewed_at timestamptz,
  created_at timestamptz not null default now(),
  check (time_out is null or time_out >= time_in),
  check ((time_out is null) = (out_method is null)),
  check (status='pending' or time_out is not null),
  check ((status='pending' and reviewed_by is null and reviewed_at is null) or
    (status in ('approved','rejected') and reviewed_by is not null and reviewed_at is not null))
);
create unique index attendance_one_open_shift on public.attendance(user_id) where time_out is null;
create index attendance_user_date on public.attendance(user_id,time_in desc);
create index attendance_pending on public.attendance(time_in desc) where status='pending' and time_out is not null;

alter table public.profiles enable row level security;
alter table public.attendance enable row level security;
-- Remove API-level writes; only controlled functions below may mutate data.
revoke all on public.profiles,public.attendance from anon,authenticated,public;
grant select on public.profiles,public.attendance to authenticated;

create function private.is_admin()
returns boolean language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.profiles p
    where p.id=(select auth.uid()) and p.role='admin' and p.active
  )
$$;
create function private.is_active()
returns boolean language sql stable security definer set search_path = ''
as $$
  select exists (select 1 from public.profiles p where p.id=(select auth.uid()) and p.active)
$$;
revoke all on function private.is_admin(),private.is_active() from public,anon,authenticated;
grant execute on function private.is_admin(),private.is_active() to authenticated;

create policy profile_read on public.profiles for select to authenticated
using (id=(select auth.uid()) or (select private.is_admin()));
create policy attendance_read on public.attendance for select to authenticated
using (((select private.is_active()) and user_id=(select auth.uid())) or (select private.is_admin()));

-- Server owns timestamps and rates. The local_face label is a client
-- assertion only, never a verified biometric proof. All shifts start pending.
-- Legacy manual labels are retained in historical records, but new punches reject manual.
create function public.record_punch(p_action text,p_method text)
returns public.attendance
language plpgsql security definer set search_path = ''
as $$
declare
  v_profile public.profiles%rowtype;
  v_shift public.attendance%rowtype;
  v_now timestamptz;
begin
  if auth.uid() is null then raise exception 'Authentication required'; end if;
  if p_action is null or p_action not in ('in','out') then raise exception 'Invalid punch action'; end if;
  if p_method is distinct from 'local_face' then raise exception 'Face verification method required'; end if;
  -- Lock profile to serialize concurrent punches from multiple devices.
  select * into v_profile from public.profiles where id=auth.uid() for update;
  if not found or not v_profile.active then raise exception 'Inactive or unregistered employee'; end if;
  select * into v_shift from public.attendance where user_id=v_profile.id and time_out is null for update;
  v_now := clock_timestamp();
  if p_action='in' then
    if v_shift.id is not null then raise exception 'You already have an open shift'; end if;
    insert into public.attendance(user_id,time_in,hourly_rate,in_method)
    values(v_profile.id,v_now,v_profile.hourly_rate,p_method) returning * into v_shift;
  else
    if v_shift.id is null then raise exception 'No open shift to close'; end if;
    update public.attendance set time_out=v_now,out_method=p_method where id=v_shift.id
    returning * into v_shift;
  end if;
  return v_shift;
end; $$;

create function public.review_attendance(p_id uuid,p_status text)
returns public.attendance
language plpgsql security definer set search_path=''
as $$
declare v_row public.attendance%rowtype;
begin
  if not private.is_admin() then raise exception 'Administrator required'; end if;
  if p_status is null or p_status not in ('approved','rejected') then raise exception 'Invalid review status'; end if;
  update public.attendance set status=p_status,reviewed_by=auth.uid(),reviewed_at=clock_timestamp()
  where id=p_id and time_out is not null and status='pending' returning * into v_row;
  if not found then raise exception 'Shift is open, missing or already reviewed'; end if;
  return v_row;
end; $$;

-- Supabase Auth accounts must be provisioned separately by the owner. This
-- function links an existing Auth user to a non-admin employee profile.
create function public.create_employee(p_id uuid,p_code text,p_name text,p_department text,p_rate numeric,p_active boolean)
returns public.profiles
language plpgsql security definer set search_path=''
as $$
declare v_row public.profiles%rowtype;
begin
  if not private.is_admin() then raise exception 'Administrator required'; end if;
  insert into public.profiles(id,employee_code,full_name,department,hourly_rate,active,role)
  values(p_id,trim(p_code),trim(p_name),trim(p_department),p_rate,p_active,'employee')
  returning * into v_row;
  return v_row;
end; $$;

create function public.update_employee(p_id uuid,p_code text,p_name text,p_department text,p_rate numeric,p_active boolean)
returns public.profiles
language plpgsql security definer set search_path=''
as $$
declare v_row public.profiles%rowtype;
begin
  if not private.is_admin() then raise exception 'Administrator required'; end if;
  select * into v_row from public.profiles where id=p_id for update;
  if not found then raise exception 'Employee not found'; end if;
  if v_row.role='admin' and not p_active then raise exception 'Administrators cannot be deactivated from the app'; end if;
  if not p_active and exists (select 1 from public.attendance where user_id=p_id and time_out is null) then
    raise exception 'Close the open shift before deactivating this employee';
  end if;
  update public.profiles set employee_code=trim(p_code),full_name=trim(p_name),department=trim(p_department),
    hourly_rate=p_rate,active=p_active,updated_at=clock_timestamp()
  where id=p_id returning * into v_row;
  return v_row;
end; $$;

revoke all on function public.record_punch(text,text),public.review_attendance(uuid,text),
  public.create_employee(uuid,text,text,text,numeric,boolean),public.update_employee(uuid,text,text,text,numeric,boolean)
from public,anon,authenticated;
grant execute on function public.record_punch(text,text),public.review_attendance(uuid,text),
  public.create_employee(uuid,text,text,text,numeric,boolean),public.update_employee(uuid,text,text,text,numeric,boolean)
to authenticated;
commit;

-- Bootstrap the first administrator AFTER adding an Auth user in the dashboard.
-- Replace placeholders and execute the INSERT separately in SQL Editor:
-- insert into public.profiles(id,employee_code,full_name,department,hourly_rate,role)
-- values ('AUTH_USER_UUID','EMP-001','Company Administrator','Administration',0,'admin');
