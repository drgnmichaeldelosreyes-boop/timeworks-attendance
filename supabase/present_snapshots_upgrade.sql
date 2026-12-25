-- Existing TimeWorks project only. This adds restricted snapshots and replaces the
-- old punch API. Review and back up the project before applying; do not rerun schema.sql.
begin;
do $$
begin
  if to_regclass('private.face_enrollments') is not null then
    raise exception 'Cloud face enrollment upgrade is already installed; do not run this historical upgrade';
  end if;
end $$;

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

-- Server owns timestamps and rates. A client face-match assertion and photo are
-- not proof of identity or liveness. All shifts start pending.
create function public.record_punch_with_photo(p_action text,p_method text,p_photo_b64 text)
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

revoke all on function public.record_punch_with_photo(text,text,text) from public,anon,authenticated;
grant execute on function public.record_punch_with_photo(text,text,text) to authenticated;
-- Do not leave older self-service no-photo RPC available to cached clients.
drop function if exists public.record_punch(text,text);
commit;
