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
