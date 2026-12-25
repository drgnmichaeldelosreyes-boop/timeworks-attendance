# TimeWorks Attendance — shared-phone kiosk

TimeWorks is a responsive HTML/CSS/JavaScript application on GitHub Pages with a Supabase cloud database. The manager dashboard handles employee records, departments and shifts, attendance evidence, review, and payroll estimates/CSV exports. The attendance kiosk is a separate, limited screen.

## Daily operation

1. On a manager's own computer or phone, open [TimeWorks manager dashboard](https://drgnmichaeldelosreyes-boop.github.io/timeworks-attendance/) and sign in with a manager's email/password.
2. Add each staff member under **Employees**. A new staff member is only a database profile with a unique Employee ID; no Supabase Auth user, email, password or employee activation code is created.
3. On the shared company phone, open [Attendance kiosk](https://drgnmichaeldelosreyes-boop.github.io/timeworks-attendance/kiosk.html). Sign in as a manager **once** to register that browser. A browser-local random credential is generated and only its SHA-256 digest is stored on the server. The manager session is not persisted.
4. Staff enter their Employee ID, enable the front camera, and select Time In or Time Out. A single compact JPEG snapshot is saved with the server timestamp in the same transaction. The camera closes, the selected identity is cleared, and the next staff member can enter their ID. There is no face matching, enrollment or liveness check in kiosk mode.
5. Review attendance, snapshots and completed shifts from the manager dashboard. Pending-review/approval-based payroll is unchanged.

Only one kiosk credential is valid at a time. Registering a replacement invalidates the previous browser; a manager can also revoke it under Settings. If browser storage is cleared, register the phone again. This is browser-level access, not hardware attestation: keep the company phone supervised and do not copy its local data. Employees knowing someone else's ID can attempt to punch under it; snapshots are evidence for manual review, not identity proof.

## Manager accounts

The existing manager stays active. A second manager can be added later in Supabase Authentication as a separate email/password user, then linked to a new `role='admin'` profile with its Auth UUID, unique employee code, name, department and rate. Both managers access the same records and can register/revoke the kiosk. Never share manager credentials or the service role/secret key.

Existing employee profiles keep their UUIDs, attendance, snapshots, schedules and legacy face enrollments. Old employee Auth users may still appear in Authentication as historical accounts; their sessions no longer authorize employee data or attendance APIs. New employees do not create Auth users. Only remove old Auth users separately after reviewing them and confirming nothing else uses them.

## Cloud deployment / upgrade

- Existing project: apply `supabase/attendance_kiosk_upgrade.sql` once, then deploy `supabase/functions/timeworks-accounts/index.ts` as Edge Function `timeworks-accounts` with gateway JWT verification disabled (the function validates the dedicated kiosk credential for every operation). Old individual activation operations are retired.
- A new project can initialize with `supabase/schema.sql` (includes previous upgrades and the new kiosk migration). Enable Vault first for preservation of legacy enrollment schema; create the manager Auth user and insert its administrator profile using the commented bootstrap instructions. Disable public sign-up.
- Configure `docs/config.js` with the Supabase project HTTPS URL and **publishable/legacy anon key only**. Never commit a privileged key. GitHub Pages serves the `docs/` directory. Unconfigured main app uses browser-only demo mode; the kiosk requires cloud configuration.
- The public browser never receives a service credential. RLS limits ordinary user sessions to active managers. Kiosk service-only RPCs validate the current credential atomically, lookup only active employees, return only minimal shift information and record camera snapshots, not salary or private photos. Old individual activation and self-punch grants are revoked. The manager dashboard still allows legacy enrollment reset for retained data.

## Attendance and payroll

- Time In/Out are server timestamps; Philippine display timezone is Asia/Manila.
- One open shift per employee; the current rate and assigned schedule are saved at Time In. Closing a shift never changes those historical values.
- New kiosk records are labelled `kiosk_photo`, not face recognition. Attendance photos are visible to managers only for seven days, with expired snapshots removed on subsequent successful punches. Existing retention is unchanged.
- Completed shifts stay pending until approved/rejected by a manager. Payroll estimates include approved hours only, use the rate captured at Time In, and exclude statutory deductions, holiday/overtime premiums and breaks. Review the estimate before payment.
- DTR CSV includes shift start/end, actual Time In/Out, scheduled break minutes, worked hours, late minutes, potential overtime, and remarks. Older shifts without captured schedule use explicitly marked assumptions; shift settings are editable by department and individually.
- A person must not lose recorded work time due to a camera issue; contact a manager to resolve exceptions. Use the kiosk only with appropriate employee notice and permission.

## Testing

`node tests/demo_logic_test.cjs` checks local demo and mocked cloud manager operations, including payroll/export and shift settings. `node tests/kiosk_logic_test.cjs` tests the actual kiosk JavaScript using synthetic snapshots and a mock backend: manager registration, invalid IDs, punch flow, camera cleanup, and revoked credential behavior. Real-device camera and authenticated manager login still require testing on the company phone.
