-- Existing dedicated TimeWorks project only: apply once after department_settings_upgrade.sql.
-- Coordinates with the updated frontend; previous builds cannot read or return protected rates.
begin;
do $$
begin
  if to_regclass('private.department_settings') is null then
    raise exception 'Install department_settings_upgrade.sql before this upgrade';
  end if;
end $$;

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

commit;
