-- Admin-approved device activation. Existing profiles and attendance are unchanged.
begin;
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
commit;
