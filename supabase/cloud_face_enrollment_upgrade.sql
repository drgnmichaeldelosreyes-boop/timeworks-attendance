-- Existing TimeWorks database only, after present_snapshots_upgrade.sql (if needed).
-- Use a dedicated TimeWorks Supabase project, back up, and verify Vault access.
begin;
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

revoke all on function public.record_punch_with_enrolled_photo(text,text,text,uuid) from public,anon,authenticated;
grant execute on function public.record_punch_with_enrolled_photo(text,text,text,uuid) to authenticated;
drop function if exists public.record_punch_with_photo(text,text,text);
drop function if exists public.record_punch(text,text);
commit;
