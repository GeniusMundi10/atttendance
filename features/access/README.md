<!-- PURPOSE: Document access ownership, database provisioning, and feature verification. -->
# Access feature

Apply `migrations/001_access.sql` in the application database before serving kiosk or receipt routes.
The attendance transaction passes its existing `pg` client to
`checkKioskEligibility(client, { employeeId, siteId })` before inserting a punch.
This call holds share locks on the active employee, site, and assignment rows until
the transaction ends. A failure throws `AccessDeniedError`.

After verifying a JWT signature, issuer, audience, expiry, and AAL, the server passes
its trusted claims to `resolveAuthenticatedSubject(client,
{ authProvider, authSubject, aal })`. Active HR operators require `aal2`;
ADMIN operators may use a verified password session (`aal1`). The returned actor carries
the AAL and is passed to
`authorizeReceiptRead(client, { actor, employeeId })`. Both deny inactive or
unlinked employees. Roles and manager relationships come only from the database.
`listReadableEmployees(client, actor, { limit, offset })` returns a bounded
selector of authorized employees, including the actor. The default limit is 50
and the maximum is 100.
An active ADMIN can list linked accounts and promote another active account in
the portal's **Admin access** section. The server rechecks the ADMIN role from
`access_operator_roles` for each list and promotion request; HR cannot grant it.
Configure `authProvider` to the verified issuer string; the exact value used in
provisioning must match it.

Biometric enrollment uses `listActiveSiteAssignments(client, employeeId)` to
return only active employee assignments to active sites as
`{ siteId, siteName }[]`. HR reset code must call
`authorizeFaceRegistrationReset(client, { actor, employeeId })` in its database
transaction. It resolves the linked subject again, requires trusted `aal2` for HR,
requires an active HR/ADMIN role from the database, and rejects managers,
receipt readers, and inactive/unlinked actors. The target employee must exist.

Provisioning is an offline operator command requiring a privileged database URL
in `ACCESS_DATABASE_URL`; it must never be exposed as an HTTP endpoint. Commands:

```text
node --experimental-strip-types features/access/provision.ts employee UUID DISPLAY_NAME [--company CODE]   # default ELT; GROWBRO people get GB00001...
node --experimental-strip-types features/access/provision.ts site UUID NAME
node --experimental-strip-types features/access/provision.ts company-site COMPANY SITE_UUID   # new sign-ups of that company are assigned this site
node --experimental-strip-types features/access/provision.ts assign-site EMPLOYEE_UUID SITE_UUID
node --experimental-strip-types features/access/provision.ts link-subject PROVIDER EMPLOYEE_UUID < SUBJECT_FILE
node --experimental-strip-types features/access/provision.ts operator-role EMPLOYEE_UUID HR|ADMIN   # first admin/offline recovery; later ADMIN grants use the portal
node --experimental-strip-types features/access/provision.ts manager-report MANAGER_UUID REPORT_UUID
node --experimental-strip-types features/access/provision.ts whatsapp EMPLOYEE_UUID +E164_NUMBER
node --experimental-strip-types features/access/provision.ts approve-signup EMAIL   # first admin only; others are approved in the app
node --experimental-strip-types features/access/provision.ts deactivate-employee EMPLOYEE_UUID
```

The link command reads the subject from stdin and rejects duplicate subject or
employee links for a provider. Run
with a database account restricted to provisioning access tables. Do not put
database URLs or subject values in shell history or logs. Restrict the subject
file to the operator and remove it through the organization's secret handling
process after provisioning.

Feature test command: `node --experimental-strip-types --test --experimental-test-isolation=none features/access/access.test.ts`.
Set `ACCESS_TEST_DATABASE_URL` to a dedicated PostgreSQL test database to run
the database tests. Each run creates and drops an isolated schema with synthetic
identities. Without that variable, the database test is reported as skipped.

## Profile

`004_profile.sql` adds department, birth date and photo paths to `access_employees`. `profile.ts` serves profile, photo upload/confirm and directory (`/api/profile/` via `http.ts`); the directory exposes only `MM-DD` birthdays. Test: `node --experimental-strip-types --test --experimental-test-isolation=none features/access/profile.test.ts` with `ACCESS_TEST_DATABASE_URL` set. Real storage calls are not covered.

## Employee management

An employee's reporting manager is set on their Admin page (`managerId`); that manager approves their leave, corrections and work from home / field work. `006_employee_admin.sql` adds `access_employees.work_type` (OFFICE, FIELD, WFH) and `access_employee_audit`. `employees.ts` lets operators search, read, edit, change a sign-in email (through `platform/supabase-admin.ts`, needs `SUPABASE_SECRET_KEY`), and deactivate or reactivate employees, each change audited; `http.ts` exports `employeesAdminApi` for `/api/employees-admin/`. Test: `node --experimental-strip-types --test --experimental-test-isolation=none features/access/employees.test.ts` with `ACCESS_TEST_DATABASE_URL` set. The real Supabase email change is not covered (stubbed `fetch`).

## Companies

`009_company.sql` adds `access_companies` (ELT, GROWBRO), `company` on employees and sign-up requests, per-company employee codes (ELT00001, GB00001) and `access_company_of`. An HR/ADMIN operator only sees and acts on their own company (`assertSameCompany`, receipt reads, employee lists, sign-up queue, face reset, admin promotion). Sign-up sends an optional `company` (default ELT); approval creates the employee in the request's company at its `company-site` default site (else the first active site by name). Test: `node --experimental-strip-types --test --experimental-test-isolation=none features/access/company.test.ts` with `ACCESS_TEST_DATABASE_URL` set. Any suite that calls `resolveAuthenticatedSubject` must run `009_company.sql` in its migration list.

Details:

- `resolveAuthenticatedSubject` puts `company` on the Actor. HR/ADMIN reads and actions are filtered by it: employees, profile, documents, onboarding, leave, corrections, field, schedule assignments, face queue, sign-up queue and admin promotion.
- Shared by both companies on purpose: shifts, holidays, grace, sites, document types, leave rules. Onboarding policy is per company.
- `009_company.sql` numbers GB codes with a BEFORE INSERT trigger; ELT keeps its sequence. Employees have an optional `whatsapp_number`.
- The web build picks its brand from `NEXT_PUBLIC_BRAND`; see [Growbro.ai](../../DEPLOYMENT.md#growbroai).
- Profile: department (the eight SMOHAAT and Founders Office codes), role (`job_title`, free text up to 80, HR-set; `005_job_title.sql`), birth date, photo. Photo links go only to operators or the person. `profileFacts` is the no-auth read for onboarding.
- Employee management: search and list 50 a page, one person's detail and history. A sign-in email change updates Supabase first, then the sign-up row. Deactivated people are refused by `resolveAuthenticatedSubject`, and `requestSignup` answers `deactivated`.
