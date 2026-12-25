# TimeWorks — Attendance & Payroll

A vanilla HTML/CSS/JavaScript attendance web app, designed to publish on GitHub Pages and connect to a cloud Supabase PostgreSQL database.

## What's included

- Responsive dashboard, employee directory, personal time clock, attendance history, CSV exports and payroll estimates. The admin-only Present Today panel lists all shifts intersecting the Philippine calendar day, with Time In/Out, matched face snapshots and review status.
- Demo mode: fictional employee records, add/edit staff, employee ID entry and separate demo administrator login, punch in/out, review shifts, export estimates. Local browser storage; never use demo mode for real employees.
- Cloud mode: Employee ID entry bound to a previously authenticated Supabase session on a private device; administrators and first-time employee setup use email/password Supabase Authentication, PostgreSQL tables, row-level security, database-enforced role checks, server timestamps, unique open shift per employee, historical hourly rates and controlled approval functions.
- Required face verification for self-service attendance: one-to-one comparison for the signed-in employee on a private device, with a locked 128-value template encrypted at rest in Supabase Vault in cloud mode, or encrypted in IndexedDB with a non-extractable browser-local WebCrypto key in demo mode. No separate enrollment passphrase. Cloud enrollment follows the authenticated account across devices. Only an administrator can reset the registered template. Each successful punch saves one cropped 240×240 JPEG from the same frame used for matching; failed scans and enrollment never save attendance photos. No manual self-service punches. Contact an administrator for documented attendance exceptions.
- Asia/Manila timezone and Philippine peso (PHP).

## Important architecture

GitHub Pages publishes the static frontend; it does **not** run a server or a database. Supabase is the cloud server (Auth, API and PostgreSQL). The database is never stored in GitHub. Do not commit real attendance data, salary records, employee information, attendance photos, passwords, biometric templates or private keys. Login and row-level security are the actual data-access controls.

## Quick demo (no cloud account)

Open a terminal in this extracted folder and run:

```bash
python -m http.server 8000 --directory docs
```

Open http://localhost:8000. In Windows, try `py -m http.server 8000 --directory docs` if `python` is unavailable. Demo records can be viewed offline; required face verification downloads the pinned models/library and needs internet and a browser supporting camera access and WebCrypto. Online Pages deployment uses HTTPS.

## Publish using GitHub's web interface

1. Create a GitHub repository named `timeworks-attendance` (choose visibility according to your GitHub plan and policy). Upload **the contents of this extracted folder**, preserving the `docs/` and `supabase/` directories. Do not upload the ZIP instead of its contents.
2. In repository **Settings → Pages**, under Build and deployment, choose **Deploy from a branch**, branch `main`, folder `/docs`, then Save.
3. Open the Pages URL shown in Settings after deployment. The demo works before configuring the cloud backend. The included empty `docs/.nojekyll` file disables Jekyll processing.

If using Git locally instead (run from this folder):

```bash
git init -b main
git add .
git commit -m "Initial TimeWorks attendance app"
git remote add origin https://github.com/YOUR_USERNAME/timeworks-attendance.git
git push -u origin main
```

## Activate the cloud database

1. Create a **new** project in [Supabase](https://supabase.com/dashboard). Keep the database password private.
2. Open its SQL Editor. Copy the contents of `supabase/schema.sql` into a new query and run once. This creates profiles, attendance, restricted policies and RPC functions. Do not rerun against an existing project or overwrite real records. In production, use reviewed migrations.
3. In Authentication settings, disable new user signups; provision users from the dashboard. Use a strong password policy and enable MFA where supported.
4. In **Authentication → Users**, add the designated administrator account with a strong password. Copy its Auth user UUID.
5. In SQL Editor, execute the following, replacing placeholders with the correct UUID and administrator name. This is the only initial admin bootstrapping step.

```sql
insert into public.profiles (id, employee_code, full_name, department, hourly_rate, role)
values ('AUTH_USER_UUID', 'EMP-001', 'Company Administrator', 'Administration', 0, 'admin');
```

6. In Supabase's project API settings (or Connect dialog), copy the project URL and the **publishable key** (or legacy anon public key). Edit `docs/config.js` in GitHub, replace the two placeholder strings, and commit. The publishable/anon key is designed to be public; RLS protects the data. **Never** use a secret/service-role key, database password or private token.
7. Reload your Pages URL, select Administrator, and sign in with the administrator account. If the project URL and public key are configured, cloud mode never silently falls back to local demo.
8. To create staff accounts, go to Supabase Authentication → Users, provision an account, then copy the account UUID. In TimeWorks → Employees → Add employee, enter that UUID, a unique Employee ID (profile employee_code), name, department and agreed hourly rate. The browser cannot create privileged Auth accounts or promote users to admin.

### Upgrade an already-installed TimeWorks database

If this exact TimeWorks schema was previously installed, back up and review the dedicated TimeWorks project. If the snapshot upgrade is not already installed, run `supabase/present_snapshots_upgrade.sql` once first. Then run `supabase/cloud_face_enrollment_upgrade.sql` **once** in that project's SQL Editor. It requires Supabase Vault; it installs a private, one-per-account enrollment registry, encrypted face templates, administrator-only reset with an audit record, and the controlled `record_punch_with_enrolled_photo` RPC. It removes the old punch RPC while preserving attendance, photos and payroll records. Then run `supabase/shift_schedules_upgrade.sql` **once** to add employee schedules, department-wide admin updates, and immutable schedule-at-Time-In records. Existing profiles retain the previous 08:00–17:00 default until assigned; new profiles default to 08:30–17:30. Older attendance records remain unchanged and have no stored schedule. Run `supabase/department_settings_upgrade.sql` **once** to enable independently saved department names, editable department defaults and administrator-only renaming. Finally run `supabase/admin_payroll_only_upgrade.sql` **once** to revoke direct read access to hourly-rate columns, add administrator-only full-row payroll endpoints and replace the punch response with a non-compensation boolean. Coordinate this upgrade with the new frontend; older cached versions use a now-restricted punch endpoint and wildcard reads. Then run `supabase/supervised_face_enrollment_upgrade.sql` **once** for administrator-only approval of employee enrollment and an approval gate on the attendance RPC. Existing non-admin templates become pending; reset and supervise a fresh enrollment if the original enrollment cannot be verified. Administrator accounts self-approve. Do not run older upgrades afterward. For a fresh project, run only the updated `schema.sql` once. Use the migration only on the dedicated TimeWorks project; it restricts direct Vault access by application roles. Test in staging with separately authenticated employee and admin accounts before updating a production site.

### Attendance photo storage and retention

- In cloud mode, both punches store an individually cropped JPEG (at most 100,000 base64 characters, typically much smaller) atomically with the corresponding attendance record in the restricted PostgreSQL snapshot table; no photos or face templates are published to GitHub. Client queries retrieve only current-day shift IDs on the admin dashboard. Ordinary employees and anonymous visitors cannot read photo rows, and direct client writes are denied. Photos are not included in CSV exports.
- By default, cloud photo access expires seven days after the server capture record; expired rows are deleted on subsequent successful punches. If there are no later punches, a database owner must schedule or run a cleanup query (`delete from public.attendance_snapshots where captured_at < now() - interval '7 days';`) to remove expired stored bytes. Configure scheduled deletion, backup retention, authorization for capture, employee notice and access audits before production. The old attendance record is kept when a photo expires. Cloud storage and bandwidth consumption depend on the number of punches.
- In demo mode, the photos and sample data are stored in this browser's local storage, and expired photos are pruned when demo data is loaded. Demo sign-in and administrator credentials are simulated, not secure access control; anyone with browser access can inspect local demo storage. Use only your own or authorized test faces, never real staff records, and clear the site's local storage and IndexedDB when finished.
- On a failed face scan no snapshot is saved. A browser may be modified, so neither the photo nor the method label is server-verified biometric proof or liveness detection. Use independent supervisor review and a documented exception process.

## Employee ID entry and enrollment

**Demo:** on the opening screen, enter an active fictional employee ID, for example `EMP-002` or `EMP-003`. This is a demonstration, not authentication. To view the test administrator dashboard, select Administrator and use the demo-only credentials `admin@timeworks.test` / `TimeWorksDemo!`. Sign out to switch accounts. These public demo credentials never authorize a cloud account.

**Cloud:** provision each employee's Supabase Auth account and linked active employee profile first. The Employee ID must exactly match the profile's employee code (case-insensitive, trimmed; leading zeros are preserved). On a new private device, enter the ID, then sign in once with the matching employee account email and password. After this, while the authenticated Supabase session remains active, opening or refreshing TimeWorks asks only for the account's Employee ID. An employee ID alone is not an authentication secret. Wrong IDs, employee attempts to enter admin accounts, unregistered devices and expired sessions cannot grant access to another employee's records. Explicit sign-out, clearing device storage, session expiry or changing devices requires secure sign-in again. On shared devices, always sign out; an active remembered session is not a kiosk security mechanism. Administrators use their own separate account credentials. No new database schema is needed for this login change; the existing authenticated profiles and row-level security apply.

**Face enrollment:** cloud users who previously enrolled only locally must enroll once more with the cloud-storage notice; existing local templates are not silently uploaded. The encrypted numeric descriptor is stored in Supabase Vault, linked to the authenticated account; the same account can use it on other devices. No raw enrollment image is stored. Demo v2 enrollments stay local and are reused; older passphrase-based demo templates require re-enrollment. Enroll face disappears after successful enrollment. Employees cannot replace or delete their enrollment through the employee interface. An administrator can open Employees → Reset face to delete the template and allow re-enrollment, leaving attendance and photos intact. Reset is audited in cloud mode. Templates persist until admin deletion/reset; backups may retain deleted data. Database owners with Vault privileges can decrypt templates; the employee RPC returns only the authenticated account’s template for browser-side matching, never other accounts. Do not enroll real staff in demo mode.

## How to use

- Staff enter their Employee ID on the opening screen. In cloud mode, the ID must match the active authenticated employee account on the private device.
- In Time clock, read and acknowledge the face verification notice, enable your camera, enroll your own face once for the account (demo: once per browser), and pass a fresh face comparison for every Time In and Time Out. An authorized supervisor must physically verify the employee ID and supervise initial enrollment. Employee templates are pending until the supervisor selects Employees → Approve face and confirms they witnessed this exact enrollment. The employee refreshes after approval. Reset a questionable enrollment; never approve it without witnessing or independently verifying it. Existing employee enrollments become pending on upgrade; administrator accounts can self-approve. Only an administrator can reset the template; contact them for deletion or re-enrollment. If an employee cannot use the camera or face matching fails, contact an administrator to document the actual work time and resolve the exception through an independently reviewed correction process; that process is not implemented as a self-service punch.
- After enrollment, enable the camera; no enrollment passphrase is required. Select Time in to begin a shift and Time out to close it; both buttons require a successful local comparison. Cloud punches are recorded at PostgreSQL server time. Only one open shift per person is permitted.
- Admin: Overview → Present Today lists every shift touching the Philippine day (including overnight clock-ins), the employee name, the time and available face crop for each punch, and the review status. Click a crop to enlarge it; use Refresh to retrieve new punches. Historical punches without a saved image show No photo rather than fabricating an image. Attendance → review completed pending shifts individually. Review evidence and exceptions before approval. Approved shifts count toward the draft payroll; rejected and open shifts do not.
- Administrator only: Payroll → select date range. Employee rates are captured at time-in, so later rate changes do not retroactively change recorded shifts. Export payroll CSV for one row per shift, including full Time In and Time Out timestamps in Asia/Manila, worked hours, approval status, captured hourly rate and draft gross estimate. Export summary CSV for employee-level totals rounded to cents. On the detail export, open shifts have blank time-out and worked hours, and only approved completed shifts contribute to draft gross pay.

- Administrator → **Settings → Shift schedules**: select a department and choose Office staff (08:30–17:30), Warehouse staff (07:30–16:30), or a custom start/end and break duration. Both presets use 60 minutes of break, editable. Choose **+ Custom department** to add a department before assigning employees. Select an existing department and edit its Department name to rename it for all assigned employees, including inactive staff. Duplicate names are rejected. Save a default schedule, and optionally apply it to existing active employees; uncheck that option for a name-only or default-only change. Saved department names appear as suggestions in Employees → Add/Edit; choosing one suggests its default hours, which may be overridden individually. The employee time clock shows the assigned schedule (or the schedule recorded for an open shift). Changes only affect new Time In records; existing records with stored schedules keep their original values. Demo sample warehouse employees start with the warehouse preset; other samples use office hours.
- Administrator only: Payroll → **Export DTR CSV** gives Date, Emp ID, Name, Shift Start, Shift End, Time In, Time Out, Break (mins), Worked Hours, Late (mins), Overtime (hrs), Remarks, one row per recorded shift sorted by date and employee. DTR uses each record’s schedule captured at Time In. For older records with no saved schedule, select current employee schedules (marked Schedule assumed) or enter a manual legacy fallback (default 08:00–17:00, 60 break minutes). Review historical assumptions before using exported hours. Optional holiday dates are manually supplied. Each schedule is anchored to the Philippine time-in date; a shift end earlier than its start is the next day. Worked hours deduct the scheduled break up to the recorded duration; late minutes are minutes after scheduled start; potential OT is time after scheduled end capped at net worked hours. All duration metrics are rounded to two decimals. If there is no time-out, break, worked hours and OT remain blank. Review status and manually selected holidays are reflected in Remarks. DTR assumptions do not change stored records, payroll estimates, or pay approval. In Excel import Emp ID as text to preserve leading zeros.

## Payroll definition and limitations

Draft regular gross estimate = sum of **elapsed hours × hourly rate captured at time-in** for approved completed shifts in the selected period. Whole shifts are attributed to the time-in date in Asia/Manila; overnight shifts are not split. Elapsed hours are not necessarily compensable hours. There is no automatic meal-break deduction, overtime, holiday/night differential, rest-day premium, minimum-wage validation, tax, SSS, PhilHealth, Pag-IBIG, leave pay, or legally compliant payslip generation. No net payroll or payment is generated. Review and correct errors using an authorized audited process; establish a payroll policy and correction/reversal workflow before real use. An administrator can review their own shift in this prototype; enable independent review/segregation of duties before production.

## Security and privacy: required production review

This is a functional starter, not a certified payroll or biometric identification system. Face matching plus the randomized eye-close and head-turn challenge is a **basic browser-side motion check, not certified liveness detection**. It can reject static photos in ordinary use but may be spoofed by replayed/generated video, a modified browser or a virtual camera. It can also reject genuine users; test with different lighting, phones, glasses and accessibility needs. The server enforces administrator enrollment approval, not the correctness of browser-reported face/motion checks. The cloud stores an encrypted numeric biometric template, the method label and matched-frame crop for review, not a server-verified identity; it cannot trust the browser's face-match claim. Never use a local match as the sole basis for pay, access, discipline, or identity. Do not use on shared public devices. Browser-local encrypted data can still be targeted by malicious scripts or compromised devices. Provide a documented administrator-managed accommodation and attendance-correction process outside employee self-service, an employee privacy notice, independent review, retention/deletion policy, documented lawful basis and privacy impact assessment with your data protection officer before deployment. Never enroll someone without their authorization.
 
Before live deployment: perform a threat model, production security review, privacy and payroll compliance review, validate camera/model performance for authorized employees, use reviewed and self-hosted pinned dependency builds (the prototype loads pinned CDN dependencies), install/update security patches, implement recovery and admin audit/corrections, enforce administrator MFA, restrict dashboard access, configure retention and backups, and test RLS with separate real test accounts. Admins can see all organization records including compensation; employees can read only the non-salary columns of their own profile and attendance. The employee interface does not render salary/compensation, payroll navigation, payroll estimates or payroll exports, and the punch response contains no rate. Demo data is synthetic and browser-local: it is not protected against browser inspection; never use real compensation data there. Actual privacy compliance depends on implementation and organizational practices, not just this code.

## Automated tests

Run `node tests/demo_logic_test.cjs` (Node.js; no dependencies). This logic harness passed during development; it is not a visual browser test. A separate optional Playwright smoke test is included (`python tests/demo_smoke_test.py`, after installing Playwright and Chromium). The local development environment lacked a working Chromium binary, so the full browser test and live cloud/face-model tests were not executed here.

## Deployment smoke test checklist

- Check initial Employee ID entry, incorrect ID, administrator ID entered through the employee form, wrong cloud account, new-device setup, sign-out, and expired sessions. The Node harness uses simulated Supabase authentication and a fake IndexedDB transaction layer with actual WebCrypto; no live Supabase session was tested. Create one admin and two non-admin test accounts. Confirm each staff member sees only their own non-compensation profile and attendance, with no payroll navigation or salary exports. With a real non-admin test session, verify that selecting/order/filtering by `hourly_rate` is denied on both profiles and attendance; calling either administrator payroll RPC or the old full-row punch RPC is denied. The new punch returns only a boolean. Confirm an unauthenticated visitor cannot query either table. Admins retain payroll and DTR exports and employee rates.
- Attempt direct client INSERT/UPDATE/DELETE to profiles/attendance as staff; expect denied. Call admin-only RPCs as staff; expect denied.
- Punch in twice from separate tabs; expect one open shift. Try time-out without a shift; expect rejection. Verify recorded timestamps originate on the server.
- Review an open shift (denied), then close and approve it; verify draft gross pay. Change the employee's hourly rate and verify old shifts retain their captured rate.
- Enroll with consent and check the camera turns off on exit; try a mismatch, unenrolled account, pending approval, static photograph and revoked camera permission; confirm all self-service punches are blocked; confirm an enrolled cloud account can use a second authenticated device, duplicate enrollment is rejected, another employee cannot retrieve the template, and only admins can reset; verify the snapshot table contains only the matched crop, and neither raw enrollment images nor face descriptors are stored there. Test admin-only image access separately from normal attendance access. Test in the actual browsers/devices.
- Check date-range, search, CSV exports, mobile layout and no-access behavior for deactivated accounts.
- Responsive layout: desktop retains the sidebar and tables; tablets use the compact navigation drawer and adaptive grids; phones show individually labeled attendance, employee and payroll cards. The drawer closes on navigation, Escape, backdrop tap or resize. On the time clock, Time In and Time Out appear within the face verification card, immediately below the camera controls. Test the login, camera permission, Time In/Out, approvals, filter controls and all CSV downloads on actual Android/iOS and desktop browsers. The Playwright smoke test also checks the layout at 1440, 1024, 768, 390 and 320 pixels.
- Do not use real employee data until these tests and production reviews are complete.

## Vibe-coding continuation prompt

> Work on this existing TimeWorks repository. Preserve the vanilla HTML/CSS/JavaScript GitHub Pages frontend, Supabase database schema and server-side authentication/authorization. Add only the requested feature. Keep employee records private, require local face verification for self-service punches and preserve administrator-managed exceptions, never store real photos or templates in GitHub; restrict attendance photo crops to the private database table; keep cloud enrollment templates encrypted in the private Vault, prevent duplicate enrollment, restrict reset to administrators, keep attendance timestamps server-generated, and never expose secret keys. Write and run tests, then explain the change and any deployment steps.

## References

- GitHub Pages: https://docs.github.com/en/pages/getting-started-with-github-pages/what-is-github-pages
- Supabase RLS: https://supabase.com/docs/guides/database/postgres/row-level-security
- Supabase JS: https://supabase.com/docs/reference/javascript/introduction
- Face-api.js (MIT): https://github.com/justadudewhohacks/face-api.js/tree/0.22.2
- Philippines National Privacy Commission: https://privacy.gov.ph/
 
Dependencies are loaded on demand from pinned CDN URLs (Supabase JS 2.49.1, face-api.js 0.22.2 and its matching weights). No third-party library binaries are bundled.
