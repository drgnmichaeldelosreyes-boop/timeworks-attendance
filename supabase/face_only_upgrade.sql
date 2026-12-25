-- TimeWorks existing installations only: reviewed SQL Editor upgrade.
-- Preserves all historical records and pending approvals. Requires current TimeWorks schema.
-- New site punches must claim local_face. A client method label is NOT proof of a biometric match.
begin;
-- This historical upgrade is superseded by present_snapshots_upgrade.sql.
-- Refuse to reinstall the old no-photo RPC after the snapshot upgrade.
do $$
begin
  if to_regclass('public.attendance_snapshots') is not null then
    raise exception 'Snapshot upgrade is already installed; do not run this historical upgrade';
  end if;
end $$;

create or replace function public.record_punch(p_action text,p_method text)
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
revoke all on function public.record_punch(text,text) from public,anon,authenticated;
grant execute on function public.record_punch(text,text) to authenticated;
commit;
