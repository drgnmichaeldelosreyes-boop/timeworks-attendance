-- Existing TimeWorks project only: apply once after admin_payroll_only_upgrade.sql.
-- Review and back up. Non-admin enrollment requires in-person supervisor approval.
begin;
do $$
begin
  if to_regprocedure('private.record_attendance_punch(text,text,text,uuid)') is null then
    raise exception 'Install admin_payroll_only_upgrade.sql before this upgrade';
  end if;
end $$;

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

commit;
