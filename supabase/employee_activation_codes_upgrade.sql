-- Replace per-device approval requests with administrator-issued single-use activation codes.
-- Keep previous device request records for audit; do not modify existing profiles,
-- enrollments, attendance, or user sessions.
begin;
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
commit;
