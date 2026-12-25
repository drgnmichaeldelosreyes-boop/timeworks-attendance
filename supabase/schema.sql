-- TimeWorks: run once in a NEW Supabase project with SQL Editor.
-- One company per project. No public sign-up or publicly accessible biometric storage.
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

-- Private attendance snapshots, not biometric templates. Restrict photos to active admins.
create table public.attendance_snapshots (
  attendance_id uuid not null references public.attendance(id) on delete cascade,
  punch text not null check (punch in ('in','out')),
  photo_b64 text not null check (char_length(photo_b64) between 8 and 100000),
  captured_at timestamptz not null,
  primary key (attendance_id,punch)
);
create index attendance_snapshots_expiry on public.attendance_snapshots(captured_at);
alter table public.attendance_snapshots enable row level security;
revoke all on public.attendance_snapshots from public,anon,authenticated;
grant select on public.attendance_snapshots to authenticated;
create policy attendance_snapshots_admin_read on public.attendance_snapshots
for select to authenticated
using ((select private.is_admin()) and captured_at >= now()-interval '7 days');

-- Vault stores the numeric enrollment as an encrypted secret. Neither employees nor
-- app administrators can query the private registry or the Vault directly.
-- Supabase hosted projects include Vault; stop the upgrade instead of storing plaintext if unavailable.
do $$
begin
  if to_regclass('vault.secrets') is null or to_regclass('vault.decrypted_secrets') is null then
    raise exception 'Enable Supabase Vault before installing cloud face enrollment';
  end if;
end $$;
revoke usage on schema vault from public,anon,authenticated;
revoke all on vault.secrets,vault.decrypted_secrets from public,anon,authenticated;

create table private.face_enrollments (
  user_id uuid primary key references public.profiles(id) on delete restrict,
  enrollment_id uuid not null unique default gen_random_uuid(),
  secret_id uuid not null unique,
  enrolled_at timestamptz not null default clock_timestamp()
);
create table private.face_enrollment_resets (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id),
  enrollment_id uuid not null,
  reset_by uuid not null references public.profiles(id),
  reset_at timestamptz not null default clock_timestamp()
);
alter table private.face_enrollments enable row level security;
alter table private.face_enrollment_resets enable row level security;
revoke all on private.face_enrollments,private.face_enrollment_resets from public,anon,authenticated;

-- Active, authenticated account only; never accepts an arbitrary user ID.
create function public.face_enrollment_status()
returns jsonb language plpgsql security definer set search_path=''
as $$
declare result jsonb;
begin
  if auth.uid() is null or not private.is_active() then raise exception 'Active account required'; end if;
  select jsonb_build_object('enrollment_id',f.enrollment_id,'enrolled_at',f.enrolled_at)
  into result from private.face_enrollments f where f.user_id=auth.uid();
  return result;
end; $$;

create function public.enroll_face_once(p_template jsonb)
returns jsonb language plpgsql security definer set search_path=''
as $$
declare v_id uuid:=gen_random_uuid(); v_secret uuid; v_row private.face_enrollments%rowtype;
begin
  if auth.uid() is null then raise exception 'Authentication required'; end if;
  perform 1 from public.profiles where id=auth.uid() and active for update;
  if not found then raise exception 'Active account required'; end if;
  if exists(select 1 from private.face_enrollments where user_id=auth.uid()) then
    raise exception 'Face already enrolled. Contact an administrator for reset';
  end if;
  if p_template is null or jsonb_typeof(p_template)<>'array' then raise exception 'Invalid face template'; end if;
  if jsonb_array_length(p_template)<>128 or octet_length(p_template::text)>12000 then raise exception 'Invalid face template'; end if;
  if exists(select 1 from jsonb_array_elements(p_template) as elems(value) where jsonb_typeof(value)<>'number') then raise exception 'Invalid face template'; end if;
  if exists(select 1 from jsonb_array_elements(p_template) as elems(value) where (value #>> '{}')::numeric not between -10 and 10) then raise exception 'Invalid face template'; end if;
  v_secret:=vault.create_secret(p_template::text,'timeworks-face-'||v_id::text,'TimeWorks encrypted numeric face enrollment');
  insert into private.face_enrollments(user_id,enrollment_id,secret_id) values(auth.uid(),v_id,v_secret) returning * into v_row;
  return jsonb_build_object('enrollment_id',v_row.enrollment_id,'enrolled_at',v_row.enrolled_at);
end; $$;

-- The template is returned only to its own authenticated account for browser-side
-- matching. The plaintext is not persisted in the browser or returned in admin lists.
create function public.get_my_face_template()
returns jsonb language plpgsql security definer set search_path=''
as $$
declare result jsonb;
begin
  if auth.uid() is null or not private.is_active() then raise exception 'Active account required'; end if;
  select jsonb_build_object('enrollment_id',f.enrollment_id,'template',s.decrypted_secret::jsonb)
  into result from private.face_enrollments f join vault.decrypted_secrets s on s.id=f.secret_id
  where f.user_id=auth.uid();
  return result;
end; $$;

create function public.list_face_enrollments()
returns jsonb language plpgsql security definer set search_path=''
as $$
begin
  if auth.uid() is null or not private.is_admin() then raise exception 'Administrator required'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('user_id',f.user_id,'enrollment_id',f.enrollment_id,'enrolled_at',f.enrolled_at))
    from private.face_enrollments f),'[]'::jsonb);
end; $$;

create function public.reset_face_enrollment(p_user_id uuid,p_enrollment_id uuid)
returns boolean language plpgsql security definer set search_path=''
as $$
declare v_row private.face_enrollments%rowtype;
begin
  if auth.uid() is null or not private.is_admin() then raise exception 'Administrator required'; end if;
  perform 1 from public.profiles where id=p_user_id for update;
  if not found then raise exception 'Employee not found'; end if;
  delete from private.face_enrollments where user_id=p_user_id and enrollment_id=p_enrollment_id returning * into v_row;
  if not found then raise exception 'Enrollment already changed. Refresh first'; end if;
  delete from vault.secrets where id=v_row.secret_id;
  insert into private.face_enrollment_resets(user_id,enrollment_id,reset_by) values(p_user_id,p_enrollment_id,auth.uid());
  return true;
end; $$;

revoke all on function public.face_enrollment_status(),public.enroll_face_once(jsonb),public.get_my_face_template(),
  public.list_face_enrollments(),public.reset_face_enrollment(uuid,uuid) from public,anon,authenticated;
grant execute on function public.face_enrollment_status(),public.enroll_face_once(jsonb),public.get_my_face_template(),
  public.list_face_enrollments(),public.reset_face_enrollment(uuid,uuid) to authenticated;

-- Server owns timestamps and rates. A client face-match assertion and photo are
-- not proof of identity or liveness. All shifts start pending.
create function public.record_punch_with_enrolled_photo(p_action text,p_method text,p_photo_b64 text,p_enrollment_id uuid)
returns public.attendance
language plpgsql security definer set search_path = ''
as $$
declare
  v_profile public.profiles%rowtype;
  v_shift public.attendance%rowtype;
  v_now timestamptz;
  v_image bytea;
begin
  if auth.uid() is null then raise exception 'Authentication required'; end if;
  if p_action is null or p_action not in ('in','out') then raise exception 'Invalid punch action'; end if;
  if p_method is distinct from 'local_face' then raise exception 'Face verification method required'; end if;
  if p_photo_b64 is null or char_length(p_photo_b64) not between 8 and 100000
    or p_photo_b64 !~ '^[A-Za-z0-9+/]+={0,2}$' then raise exception 'A compact JPEG snapshot is required'; end if;
  v_image := decode(p_photo_b64,'base64');
  if octet_length(v_image)<4 then raise exception 'Invalid JPEG snapshot'; end if;
  if get_byte(v_image,0)<>255 or get_byte(v_image,1)<>216
    or get_byte(v_image,octet_length(v_image)-2)<>255
    or get_byte(v_image,octet_length(v_image)-1)<>217 then raise exception 'Invalid JPEG snapshot'; end if;
  -- Lock profile to serialize concurrent punches from multiple devices.
  select * into v_profile from public.profiles where id=auth.uid() for update;
  if not found or not v_profile.active then raise exception 'Inactive or unregistered employee'; end if;
  if p_enrollment_id is null or not exists(select 1 from private.face_enrollments
    where user_id=v_profile.id and enrollment_id=p_enrollment_id) then
    raise exception 'Face enrollment changed or is missing. Refresh and contact your administrator';
  end if;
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
  -- Store the attendance and its photo atomically. No photo is returned to the caller.
  insert into public.attendance_snapshots(attendance_id,punch,photo_b64,captured_at)
  values(v_shift.id,p_action,p_photo_b64,v_now);
  -- Access expires at seven days; remove expired rows at the next successful punch.
  delete from public.attendance_snapshots where captured_at < v_now-interval '7 days';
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

revoke all on function public.record_punch_with_enrolled_photo(text,text,text,uuid),public.review_attendance(uuid,text),
  public.create_employee(uuid,text,text,text,numeric,boolean),public.update_employee(uuid,text,text,text,numeric,boolean)
from public,anon,authenticated;
grant execute on function public.record_punch_with_enrolled_photo(text,text,text,uuid),public.review_attendance(uuid,text),
  public.create_employee(uuid,text,text,text,numeric,boolean),public.update_employee(uuid,text,text,text,numeric,boolean)
to authenticated;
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

-- Salary privacy: employees can read only the non-compensation columns on their
-- own rows through the existing RLS policies. Full rows require admin-only RPCs.
revoke select on public.profiles,public.attendance from public,anon,authenticated;
revoke select (hourly_rate) on public.profiles from public,anon,authenticated;
revoke select (hourly_rate) on public.attendance from public,anon,authenticated;
grant select (id,employee_code,full_name,department,role,active,created_at,updated_at,
  shift_start,shift_end,break_minutes) on public.profiles to authenticated;
grant select (id,user_id,time_in,time_out,in_method,out_method,status,reviewed_by,reviewed_at,
  created_at,shift_start,shift_end,break_minutes) on public.attendance to authenticated;

-- Return a bounded page only after checking the current administrator role.
-- The private functions are not exposed to the Data API directly.
create function private.admin_payroll_profiles(p_offset integer)
returns jsonb language plpgsql stable security definer set search_path=''
as $$
begin
  if auth.uid() is null or not private.is_admin() then raise exception 'Administrator required'; end if;
  if p_offset is null or p_offset<0 then raise exception 'Invalid page'; end if;
  return coalesce((select jsonb_agg(to_jsonb(p) order by p.employee_code desc,p.id)
    from (select * from public.profiles order by employee_code desc,id limit 500 offset p_offset) p),'[]'::jsonb);
end; $$;
create function private.admin_payroll_attendance(p_offset integer)
returns jsonb language plpgsql stable security definer set search_path=''
as $$
begin
  if auth.uid() is null or not private.is_admin() then raise exception 'Administrator required'; end if;
  if p_offset is null or p_offset<0 then raise exception 'Invalid page'; end if;
  return coalesce((select jsonb_agg(to_jsonb(a) order by a.time_in desc,a.id)
    from (select * from public.attendance order by time_in desc,id limit 500 offset p_offset) a),'[]'::jsonb);
end; $$;
revoke all on function private.admin_payroll_profiles(integer),private.admin_payroll_attendance(integer)
  from public,anon,authenticated;
grant execute on function private.admin_payroll_profiles(integer),private.admin_payroll_attendance(integer)
  to authenticated;
create function public.admin_payroll_profiles(p_offset integer)
returns jsonb language sql stable security invoker set search_path=''
as $$ select private.admin_payroll_profiles(p_offset) $$;
create function public.admin_payroll_attendance(p_offset integer)
returns jsonb language sql stable security invoker set search_path=''
as $$ select private.admin_payroll_attendance(p_offset) $$;
revoke all on function public.admin_payroll_profiles(integer),public.admin_payroll_attendance(integer)
  from public,anon,authenticated;
grant execute on function public.admin_payroll_profiles(integer),public.admin_payroll_attendance(integer)
  to authenticated;

-- Existing punch function returns the full attendance row, including the rate.
-- Restrict it to its owner and use a boolean-only wrapper for all employee punches.
revoke all on function public.record_punch_with_enrolled_photo(text,text,text,uuid)
  from public,anon,authenticated;
create function private.record_attendance_punch(p_action text,p_method text,p_photo_b64 text,p_enrollment_id uuid)
returns boolean language plpgsql security definer set search_path=''
as $$
begin
  if auth.uid() is null then raise exception 'Authentication required'; end if;
  perform public.record_punch_with_enrolled_photo(p_action,p_method,p_photo_b64,p_enrollment_id);
  return true;
end; $$;
revoke all on function private.record_attendance_punch(text,text,text,uuid) from public,anon,authenticated;
grant execute on function private.record_attendance_punch(text,text,text,uuid) to authenticated;
create function public.record_attendance_punch(p_action text,p_method text,p_photo_b64 text,p_enrollment_id uuid)
returns boolean language sql security invoker set search_path=''
as $$ select private.record_attendance_punch(p_action,p_method,p_photo_b64,p_enrollment_id) $$;
revoke all on function public.record_attendance_punch(text,text,text,uuid) from public,anon,authenticated;
grant execute on function public.record_attendance_punch(text,text,text,uuid) to authenticated;

-- Supervisors must approve employee enrollment before it authorizes attendance.
-- Existing employee templates are pending until personally reviewed or reset.
alter table private.face_enrollments
  add column approved_at timestamptz,
  add column approved_by uuid references public.profiles(id),
  add constraint face_approval_pair check ((approved_at is null)=(approved_by is null));
-- Administrator accounts can supervise their own enrollment; employee accounts cannot.
update private.face_enrollments f set approved_at=clock_timestamp(),approved_by=f.user_id
  from public.profiles p where p.id=f.user_id and p.role='admin' and p.active;
create function private.initialize_face_approval()
returns trigger language plpgsql security invoker set search_path=''
as $$
begin
  if exists(select 1 from public.profiles where id=new.user_id and role='admin' and active) then
    new.approved_at=clock_timestamp();new.approved_by=new.user_id;
  else
    new.approved_at=null;new.approved_by=null;
  end if;
  return new;
end; $$;
revoke all on function private.initialize_face_approval() from public,anon,authenticated;
create trigger initialize_face_approval before insert on private.face_enrollments
for each row execute function private.initialize_face_approval();

create or replace function public.face_enrollment_status()
returns jsonb language plpgsql security definer set search_path=''
as $$
declare result jsonb;
begin
  if auth.uid() is null or not private.is_active() then raise exception 'Active account required'; end if;
  select jsonb_build_object('enrollment_id',f.enrollment_id,'enrolled_at',f.enrolled_at,'approved',f.approved_at is not null)
  into result from private.face_enrollments f where f.user_id=auth.uid();
  return result;
end; $$;

create or replace function public.list_face_enrollments()
returns jsonb language plpgsql security definer set search_path=''
as $$
begin
  if auth.uid() is null or not private.is_admin() then raise exception 'Administrator required'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('user_id',f.user_id,'enrollment_id',f.enrollment_id,
    'enrolled_at',f.enrolled_at,'approved',f.approved_at is not null,'approved_at',f.approved_at,'approved_by',f.approved_by))
    from private.face_enrollments f),'[]'::jsonb);
end; $$;

create or replace function public.get_my_face_template()
returns jsonb language plpgsql security definer set search_path=''
as $$
declare result jsonb;
begin
  if auth.uid() is null or not private.is_active() then raise exception 'Active account required'; end if;
  select jsonb_build_object('enrollment_id',f.enrollment_id,'template',s.decrypted_secret::jsonb)
  into result from private.face_enrollments f join vault.decrypted_secrets s on s.id=f.secret_id
  where f.user_id=auth.uid() and f.approved_at is not null;
  return result;
end; $$;

create function private.approve_face_enrollment(p_user_id uuid,p_enrollment_id uuid)
returns boolean language plpgsql security definer set search_path=''
as $$
begin
  if auth.uid() is null or not private.is_admin() then raise exception 'Administrator required'; end if;
  perform 1 from public.profiles where id=p_user_id and active for update;
  if not found then raise exception 'Active employee required'; end if;
  update private.face_enrollments set approved_at=clock_timestamp(),approved_by=auth.uid()
    where user_id=p_user_id and enrollment_id=p_enrollment_id and approved_at is null;
  if not found then raise exception 'Pending enrollment changed. Refresh first'; end if;
  return true;
end; $$;
revoke all on function private.approve_face_enrollment(uuid,uuid) from public,anon,authenticated;
grant execute on function private.approve_face_enrollment(uuid,uuid) to authenticated;
create function public.approve_face_enrollment(p_user_id uuid,p_enrollment_id uuid)
returns boolean language sql security invoker set search_path=''
as $$ select private.approve_face_enrollment(p_user_id,p_enrollment_id) $$;
revoke all on function public.approve_face_enrollment(uuid,uuid) from public,anon,authenticated;
grant execute on function public.approve_face_enrollment(uuid,uuid) to authenticated;

-- Gate the only callable punch path under the same profile lock used for reset/enrollment.
-- The browser motion challenge is not server-verified liveness or proof of identity.
create or replace function private.record_attendance_punch(p_action text,p_method text,p_photo_b64 text,p_enrollment_id uuid)
returns boolean language plpgsql security definer set search_path=''
as $$
begin
  if auth.uid() is null then raise exception 'Authentication required'; end if;
  perform 1 from public.profiles where id=auth.uid() and active for update;
  if not found then raise exception 'Active account required'; end if;
  if not exists(select 1 from private.face_enrollments where user_id=auth.uid()
    and enrollment_id=p_enrollment_id and approved_at is not null) then
    raise exception 'Face enrollment missing, changed or awaiting administrator approval';
  end if;
  perform public.record_punch_with_enrolled_photo(p_action,p_method,p_photo_b64,p_enrollment_id);
  return true;
end; $$;
revoke all on function public.record_punch_with_enrolled_photo(text,text,text,uuid) from public,anon,authenticated;
revoke all on function public.face_enrollment_status(),public.list_face_enrollments(),public.get_my_face_template()
  from public,anon,authenticated;
grant execute on function public.face_enrollment_status(),public.list_face_enrollments(),public.get_my_face_template()
  to authenticated;


-- Device activation service (administrator-approved private devices).
create table private.employee_device_requests (
  request_id uuid primary key,
  user_id uuid not null references public.profiles(id) on delete cascade,
  secret_hash text not null check (secret_hash ~ '^[0-9a-f]{64}$'),
  profile_updated_at timestamptz not null,
  created_at timestamptz not null default clock_timestamp(),
  expires_at timestamptz not null,
  approved_at timestamptz,
  approved_by uuid references public.profiles(id),
  consumed_at timestamptz
);
create index employee_device_requests_user_expiry on private.employee_device_requests(user_id,expires_at);
alter table private.employee_device_requests enable row level security;
revoke all on private.employee_device_requests from public,anon,authenticated;
grant usage on schema private to service_role;
grant select,insert,update,delete on private.employee_device_requests to service_role;

-- Only the server may call these invoker RPCs. No direct anonymous/authenticated access.
-- An unknown/inactive code produces the same externally visible pending response.
create function public.request_employee_device(p_employee_code text,p_request_id uuid,p_secret_hash text)
returns void language plpgsql security invoker set search_path=''
as $$
declare v_id uuid; v_updated timestamptz;
begin
  select id,updated_at into v_id,v_updated from public.profiles
    where lower(trim(employee_code))=lower(trim(p_employee_code)) and role='employee' and active
    for update;
  if v_id is null then return; end if;
  delete from private.employee_device_requests where user_id=v_id and expires_at<clock_timestamp();
  if (select count(*) from private.employee_device_requests where user_id=v_id and consumed_at is null)>=5 then return; end if;
  insert into private.employee_device_requests(request_id,user_id,secret_hash,profile_updated_at,expires_at)
    values(p_request_id,v_id,p_secret_hash,v_updated,clock_timestamp()+interval '30 minutes')
    on conflict(request_id) do nothing;
end; $$;
create function public.list_employee_device_requests(p_admin_id uuid)
returns jsonb language plpgsql security invoker set search_path=''
as $$
begin
  if not exists(select 1 from public.profiles where id=p_admin_id and role='admin' and active) then return '[]'::jsonb; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('request_id',r.request_id,'employee_code',p.employee_code,
    'full_name',p.full_name,'created_at',r.created_at,'expires_at',r.expires_at) order by r.created_at desc)
    from private.employee_device_requests r join public.profiles p on p.id=r.user_id
    where r.expires_at>clock_timestamp() and r.approved_at is null and r.consumed_at is null
      and p.active and p.role='employee' and p.updated_at=r.profile_updated_at),'[]'::jsonb);
end; $$;
create function public.approve_employee_device(p_admin_id uuid,p_request_id uuid)
returns boolean language plpgsql security invoker set search_path=''
as $$
begin
  if not exists(select 1 from public.profiles where id=p_admin_id and role='admin' and active) then return false; end if;
  update private.employee_device_requests r set approved_at=clock_timestamp(),approved_by=p_admin_id
    from public.profiles p where r.request_id=p_request_id and r.user_id=p.id
      and p.role='employee' and p.active and p.updated_at=r.profile_updated_at
      and r.approved_at is null and r.consumed_at is null and r.expires_at>clock_timestamp();
  return found;
end; $$;
-- Consume exactly once, only after approval and with the secret generated on the requesting device.
create function public.consume_employee_device(p_request_id uuid,p_secret_hash text)
returns uuid language plpgsql security invoker set search_path=''
as $$
declare v_id uuid;
begin
  update private.employee_device_requests r set consumed_at=clock_timestamp()
  from public.profiles p where r.request_id=p_request_id and r.user_id=p.id
    and p.active and p.role='employee' and p.updated_at=r.profile_updated_at
    and r.secret_hash=p_secret_hash and r.approved_at is not null and r.consumed_at is null
    and r.expires_at>clock_timestamp()
  returning r.user_id into v_id;
  return v_id;
end; $$;
revoke all on function public.request_employee_device(text,uuid,text),public.list_employee_device_requests(uuid),public.approve_employee_device(uuid,uuid),public.consume_employee_device(uuid,text) from public,anon,authenticated;
grant execute on function public.request_employee_device(text,uuid,text),public.list_employee_device_requests(uuid),public.approve_employee_device(uuid,uuid),public.consume_employee_device(uuid,text) to service_role;


-- One-time device activation codes (replaces approval requests).
create table private.employee_activation_codes (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  code_hash text not null check (code_hash ~ '^[0-9a-f]{64}$'),
  profile_updated_at timestamptz not null,
  issued_by uuid not null references public.profiles(id),
  issued_at timestamptz not null,
  expires_at timestamptz not null,
  consumed_at timestamptz,
  check (expires_at > issued_at)
);
alter table private.employee_activation_codes enable row level security;
revoke all on private.employee_activation_codes from public,anon,authenticated;
grant usage on schema private to service_role;
grant select,insert,update on private.employee_activation_codes to service_role;

-- Invoker RPCs are callable only by the Edge Function's server credential.
-- The function verifies the signed-in administrator before requesting issuance;
-- the database independently verifies both the administrator and target roles.
create function public.issue_employee_activation(p_user_id uuid,p_admin_id uuid,p_code_hash text)
returns timestamptz language plpgsql security invoker set search_path=''
as $$
declare v_expiry timestamptz; v_now timestamptz:=clock_timestamp();
begin
  insert into private.employee_activation_codes(user_id,code_hash,profile_updated_at,issued_by,issued_at,expires_at,consumed_at)
  select e.id,p_code_hash,e.updated_at,a.id,v_now,v_now+interval '30 minutes',null
    from public.profiles e cross join public.profiles a
    where e.id=p_user_id and e.role='employee' and e.active
      and a.id=p_admin_id and a.role='admin' and a.active
  on conflict(user_id) do update set code_hash=excluded.code_hash,profile_updated_at=excluded.profile_updated_at,
    issued_by=excluded.issued_by,issued_at=excluded.issued_at,expires_at=excluded.expires_at,consumed_at=null
  returning expires_at into v_expiry;
  return v_expiry;
end; $$;

-- Atomic consume: only the correct employee ID and unexpired, unused code
-- can yield the matching active employee's identity.
create function public.consume_employee_activation(p_employee_code text,p_code_hash text)
returns uuid language plpgsql security invoker set search_path=''
as $$
declare v_user uuid;
begin
  update private.employee_activation_codes c set consumed_at=clock_timestamp()
    from public.profiles p
    where p.id=c.user_id and p.role='employee' and p.active and p.updated_at=c.profile_updated_at
      and lower(trim(p.employee_code))=lower(trim(p_employee_code))
      and c.code_hash=p_code_hash and c.consumed_at is null and c.expires_at>clock_timestamp()
  returning c.user_id into v_user;
  return v_user;
end; $$;
revoke all on function public.issue_employee_activation(uuid,uuid,text),public.consume_employee_activation(text,text) from public,anon,authenticated;
grant execute on function public.issue_employee_activation(uuid,uuid,text),public.consume_employee_activation(text,text) to service_role;
-- Retire the old device-approval RPCs; prior request rows are retained, not deleted.
revoke execute on function public.request_employee_device(text,uuid,text),public.list_employee_device_requests(uuid),public.approve_employee_device(uuid,uuid),public.consume_employee_device(uuid,text) from service_role;


-- Shared attendance kiosk: employee profiles no longer require auth.users.
-- Existing profile UUIDs, shifts, photos and enrollment history are retained.
-- The manager-only FK still prevents accidental deletion of manager accounts.
alter table public.profiles drop constraint profiles_id_fkey;
alter table public.profiles add column manager_auth_id uuid references auth.users(id) on delete restrict;
update public.profiles set manager_auth_id=id where role='admin';
alter table public.profiles add constraint profiles_manager_identity check (
  (role='admin' and manager_auth_id is not null and manager_auth_id=id)
  or (role='employee' and manager_auth_id is null)
);
create function private.link_manager_identity() returns trigger
language plpgsql security invoker set search_path='' as $$
begin
  new.manager_auth_id:=case when new.role='admin' then new.id else null end;
  return new;
end; $$;
revoke all on function private.link_manager_identity() from public,anon,authenticated;
create trigger link_manager_identity before insert or update on public.profiles
for each row execute function private.link_manager_identity();

-- Only managers can read profiles, records and salary data through user sessions.
alter policy profile_read on public.profiles using ((select private.is_admin()));
alter policy attendance_read on public.attendance using ((select private.is_admin()));
create or replace function private.is_active() returns boolean
language sql stable security definer set search_path='' as $$
  select private.is_admin()
$$;
-- Retire employee individual-account activation and self-punch APIs.
revoke execute on function public.issue_employee_activation(uuid,uuid,text),public.consume_employee_activation(text,text) from service_role;
revoke execute on function public.face_enrollment_status(),public.enroll_face_once(jsonb),public.get_my_face_template(),
  public.record_attendance_punch(text,text,text,uuid),private.record_attendance_punch(text,text,text,uuid)
from public,anon,authenticated;
-- Keep old enrollment registry and admin review/reset functions unchanged.

-- Label new evidence accurately rather than claiming facial recognition.
alter table public.attendance drop constraint attendance_in_method_check;
alter table public.attendance drop constraint attendance_out_method_check;
alter table public.attendance add constraint attendance_in_method_check
  check (in_method in ('manual','local_face','kiosk_photo'));
alter table public.attendance add constraint attendance_out_method_check
  check (out_method in ('manual','local_face','kiosk_photo'));

-- A single revocable credential for one browser. Only a SHA-256 digest is saved.
create table private.attendance_kiosk (
  singleton boolean primary key default true check (singleton),
  token_hash text check (token_hash ~ '^[0-9a-f]{64}$'),
  registered_by uuid not null references public.profiles(id),
  registered_at timestamptz not null,
  revoked_at timestamptz,
  check ((token_hash is null)=(revoked_at is not null))
);
alter table private.attendance_kiosk enable row level security;
revoke all on private.attendance_kiosk from public,anon,authenticated;
grant select on private.attendance_kiosk to service_role;

create function private.register_attendance_kiosk(p_token_hash text) returns boolean
language plpgsql security definer set search_path='' as $$
begin
  if auth.uid() is null or not private.is_admin() then raise exception 'Manager required'; end if;
  if p_token_hash is null or p_token_hash !~ '^[0-9a-f]{64}$' then raise exception 'Invalid kiosk credential'; end if;
  insert into private.attendance_kiosk(singleton,token_hash,registered_by,registered_at,revoked_at)
  values(true,p_token_hash,auth.uid(),clock_timestamp(),null)
  on conflict(singleton) do update set token_hash=excluded.token_hash,
    registered_by=excluded.registered_by,registered_at=excluded.registered_at,revoked_at=null;
  return true;
end; $$;
create function private.revoke_attendance_kiosk() returns boolean
language plpgsql security definer set search_path='' as $$
begin
  if auth.uid() is null or not private.is_admin() then raise exception 'Manager required'; end if;
  update private.attendance_kiosk set token_hash=null,revoked_at=clock_timestamp() where singleton and token_hash is not null;
  return true;
end; $$;
create function private.attendance_kiosk_status() returns jsonb
language plpgsql security definer set search_path='' as $$
begin
  if auth.uid() is null or not private.is_admin() then raise exception 'Manager required'; end if;
  return coalesce((select jsonb_build_object('active',token_hash is not null,'registered_at',registered_at,'revoked_at',revoked_at)
    from private.attendance_kiosk where singleton),'{"active":false}'::jsonb);
end; $$;
create function public.register_attendance_kiosk(p_token_hash text) returns boolean
language sql security invoker set search_path='' as $$ select private.register_attendance_kiosk(p_token_hash) $$;
create function public.revoke_attendance_kiosk() returns boolean
language sql security invoker set search_path='' as $$ select private.revoke_attendance_kiosk() $$;
create function public.attendance_kiosk_status() returns jsonb
language sql security invoker set search_path='' as $$ select private.attendance_kiosk_status() $$;
revoke all on function private.register_attendance_kiosk(text),private.revoke_attendance_kiosk(),private.attendance_kiosk_status(),
  public.register_attendance_kiosk(text),public.revoke_attendance_kiosk(),public.attendance_kiosk_status() from public,anon,authenticated;
grant execute on function private.register_attendance_kiosk(text),private.revoke_attendance_kiosk(),private.attendance_kiosk_status(),
  public.register_attendance_kiosk(text),public.revoke_attendance_kiosk(),public.attendance_kiosk_status() to authenticated;

-- Service-only RPCs. A row share lock serializes a punch with kiosk replacement/revocation.
create function private.check_attendance_kiosk(p_token_hash text) returns void
language plpgsql security invoker set search_path='' as $$
begin
  perform 1 from private.attendance_kiosk where singleton and token_hash=p_token_hash for share;
  if not found then raise exception 'Kiosk is not authorized'; end if;
end; $$;
-- A row lock requires an UPDATE table privilege even for SELECT FOR SHARE.
grant update on private.attendance_kiosk to service_role;
revoke all on function private.check_attendance_kiosk(text) from public,anon,authenticated;
grant execute on function private.check_attendance_kiosk(text) to service_role;
create function public.kiosk_ping(p_token_hash text) returns boolean
language plpgsql security invoker set search_path='' as $$
begin
  perform private.check_attendance_kiosk(p_token_hash);
  return true;
end; $$;
create function public.kiosk_lookup(p_token_hash text,p_employee_code text) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare p public.profiles%rowtype; r public.attendance%rowtype;
begin
  perform private.check_attendance_kiosk(p_token_hash);
  select * into p from public.profiles where lower(trim(employee_code))=lower(trim(p_employee_code))
    and role='employee' and active;
  if not found then raise exception 'Employee ID not found or inactive'; end if;
  select * into r from public.attendance where user_id=p.id and
    (time_out is null or (time_in at time zone 'Asia/Manila')::date=(clock_timestamp() at time zone 'Asia/Manila')::date)
    order by (time_out is null) desc,time_in desc limit 1;
  return jsonb_build_object('id',p.id,'employee_code',p.employee_code,'full_name',p.full_name,
    'shift_start',p.shift_start,'shift_end',p.shift_end,'open_shift_id',case when r.time_out is null then r.id else null end,
    'time_in',r.time_in,'time_out',r.time_out);
end; $$;
create function public.kiosk_punch(p_token_hash text,p_employee_id uuid,p_employee_code text,
  p_action text,p_open_shift_id uuid,p_photo_b64 text) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare p public.profiles%rowtype; r public.attendance%rowtype; v_now timestamptz; v_image bytea;
begin
  perform private.check_attendance_kiosk(p_token_hash);
  if p_action is null or p_action not in ('in','out') then raise exception 'Invalid punch action'; end if;
  if p_photo_b64 is null or char_length(p_photo_b64) not between 8 and 100000
    or p_photo_b64 !~ '^[A-Za-z0-9+/]+={0,2}$' then raise exception 'A compact JPEG snapshot is required'; end if;
  v_image:=decode(p_photo_b64,'base64');
  if octet_length(v_image)<4 then raise exception 'Invalid JPEG snapshot'; end if;
  if get_byte(v_image,0)<>255 or get_byte(v_image,1)<>216
    or get_byte(v_image,octet_length(v_image)-2)<>255 or get_byte(v_image,octet_length(v_image)-1)<>217 then
    raise exception 'Invalid JPEG snapshot'; end if;
  select * into p from public.profiles where id=p_employee_id and lower(trim(employee_code))=lower(trim(p_employee_code))
    and role='employee' and active for update;
  if not found then raise exception 'Employee ID not found or inactive'; end if;
  select * into r from public.attendance where user_id=p.id and time_out is null for update;
  v_now:=clock_timestamp();
  if p_action='in' then
    if p_open_shift_id is not null or r.id is not null then raise exception 'An open shift already exists. Enter your ID again.'; end if;
    insert into public.attendance(user_id,time_in,hourly_rate,in_method)
      values(p.id,v_now,p.hourly_rate,'kiosk_photo') returning * into r;
  else
    if r.id is null or p_open_shift_id is distinct from r.id then raise exception 'Open shift changed. Enter your ID again.'; end if;
    update public.attendance set time_out=v_now,out_method='kiosk_photo' where id=r.id returning * into r;
  end if;
  insert into public.attendance_snapshots(attendance_id,punch,photo_b64,captured_at)
    values(r.id,p_action,p_photo_b64,v_now);
  delete from public.attendance_snapshots where captured_at<v_now-interval '7 days';
  return jsonb_build_object('action',p_action,'recorded_at',v_now);
end; $$;
revoke all on function public.kiosk_ping(text),public.kiosk_lookup(text,text),public.kiosk_punch(text,uuid,text,text,uuid,text)
  from public,anon,authenticated;
grant execute on function public.kiosk_ping(text),public.kiosk_lookup(text,text),public.kiosk_punch(text,uuid,text,text,uuid,text)
  to service_role;

commit;

-- Bootstrap the first administrator AFTER adding an Auth user in the dashboard.
-- Replace placeholders and execute the INSERT separately in SQL Editor:
-- insert into public.profiles(id,employee_code,full_name,department,hourly_rate,role)
-- values ('AUTH_USER_UUID','EMP-001','Company Administrator','Administration',0,'admin');
