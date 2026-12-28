<!-- PURPOSE: Shared names for profile, grace, documents, onboarding and field attendance, so each feature can be built on its own. -->
# People v2 contract

Rules from `contracts/kiosk.md` still hold: JSON, UTC ISO instants, UUIDs, TypeScript server modules with explicit `.ts` imports, Node built-ins and `pg` only, migrations and tests inside the feature folder. Dates are `YYYY-MM-DD` in IST. Operators are `HR` or `ADMIN` (`access_operator_roles`). "Admin only" means `authorizeAdmin` in `features/access/access.ts`; "operator" means `authorizeHrOperator`.

Every feature HTTP module exports `<name>Api(request: Request, parts: string[]): Promise<Response>` (pattern: `features/schedule/http.ts`), resolves the actor with `portalIdentity` + `resolveAuthenticatedSubject`, runs in `transaction`, and throws `HttpError(status, code)` from `platform/http.ts` for its own errors. `AccessDeniedError` and the attendance errors are already mapped by `platform/api.ts`. The coordinator mounts `parts[0]` prefixes in `platform/api.ts`: `profile`, `documents`, `onboarding`, `field` (and `schedule` already exists).

Web pages call `api<T>(path, token, init)` and use `Icon` from `apps/web/app/AppShell.tsx` (new icons: `cake`, `file`, `pin`, `camera`, `user`, `list`). Paths passed to `api` are relative to `/api/`.

## 1. Storage: `platform/storage.ts`
Server-only. Env: `NEXT_PUBLIC_SUPABASE_URL`, `SUPABASE_SECRET_KEY` (missing key → `HttpError(503,'storage_unavailable')`). Send the key as the `apikey` header; when it is a legacy JWT (starts `eyJ`) also send `Authorization: Bearer`.
```ts
export type Bucket = 'profile-photos' | 'employee-documents'
export type FileKind = 'pdf' | 'jpeg' | 'png'
export const LIMITS: Record<Bucket, { maxBytes: number, kinds: FileKind[] }>
  // profile-photos 2 MiB jpeg|png · employee-documents 5 MiB pdf|jpeg|png
export function sniff(bytes: Uint8Array): FileKind | null          // %PDF- · FF D8 FF · 89 50 4E 47 0D 0A 1A 0A
export async function signUpload(bucket: Bucket, path: string): Promise<string>                 // absolute URL; browser PUTs the file to it
export async function signDownload(bucket: Bucket, path: string, seconds: number): Promise<string>
export async function signDownloads(bucket: Bucket, paths: string[], seconds: number): Promise<Map<string, string>> // one request
export async function confirmUpload(bucket: Bucket, path: string): Promise<FileKind>
  // reads size + first 8 bytes; missing, too large or wrong kind → removes the object, throws HttpError(422,'invalid_file')
export async function remove(bucket: Bucket, paths: string[]): Promise<void>
```
Storage paths are made by the server only, never taken from the client: photos `<employeeId>/<uuid>.img`, documents `<employeeId>/<documentId>`. Buckets are private; the coordinator creates them with the same size/type limits.

## 2. Profile: `features/access`
Migration `004_profile.sql` on `access_employees`: `department text CHECK (department IN ('SALES','MARKETING','OPERATIONS','HR','ADMIN','ACCOUNTS','TECH','FOUNDERS_OFFICE'))`, `birth_date date CHECK (birth_date >= '1940-01-01')`, `photo_path text`, `pending_photo_path text`. Migration `005_job_title.sql` adds `job_title text` (role, e.g. "Sales Executive"; up to 80 chars, HR-set; blank clears; `400 invalid_job_title`), returned as `jobTitle` on `Profile` and `DirectoryEntry` and accepted by POST `:employeeId`.

`features/access/profile.ts`:
```ts
export const DEPARTMENTS = ['SALES','MARKETING','OPERATIONS','HR','ADMIN','ACCOUNTS','TECH','FOUNDERS_OFFICE'] as const
export type Department = typeof DEPARTMENTS[number]
export const DEPARTMENT_LABELS: Record<Department, string> // Sales, Marketing, Operations, HR, Admin, Accounts, Tech, Founders Office
export type Profile = { employeeId: string, employeeCode: string, displayName: string, department: Department | null,
  birthDate: string | null, photoUrl: string | null }        // only to self or operator
export type DirectoryEntry = { employeeId: string, employeeCode: string, displayName: string, department: Department | null,
  birthday: string | null /* 'MM-DD', never the year */, photoUrl: string | null /* operator or self only */ }
export async function readProfile(client, actor, employeeId): Promise<Profile>               // self or operator
export async function updateEmployeeProfile(client, actor, employeeId, input: { department?: unknown, birthDate?: unknown }): Promise<Profile> // operator
export async function startPhotoUpload(client, actor): Promise<{ uploadUrl: string }>         // sets pending_photo_path
export async function confirmPhoto(client, actor): Promise<Profile>                            // jpeg|png only; old object removed
export async function listDirectory(client, actor): Promise<DirectoryEntry[]>                   // same scope as listReadableEmployees; photo links 1 h, one signDownloads call
export async function profileFacts(client, employeeIds: string[]): Promise<Map<string, { hasDetails: boolean, hasPhoto: boolean }>> // no auth; hasDetails = department and birth_date set
```
Errors: `400 invalid_department`, `400 invalid_birth_date` (not a real date, before 1940, or under 15 years old), `409 no_pending_photo`.

`features/access/http.ts` → `profileApi`, under `/api/profile/`:
| Method path | Body | Response |
|---|---|---|
| GET `me` | | `Profile` |
| POST `me/photo/upload-url` | `{}` | `{uploadUrl}` |
| POST `me/photo/confirm` | `{}` | `Profile` |
| GET `directory` | | `{people: DirectoryEntry[]}` |
| GET `:employeeId` | | `Profile` |
| POST `:employeeId` | `{department?, birthDate?}` | `Profile` (operator) |

## 3. Grace: `features/schedule`
Migration `003_grace.sql`: `schedule_shifts.grace_minutes smallint NOT NULL DEFAULT 10 CHECK (grace_minutes BETWEEN 0 AND 120)`. Grace is never part of `Shift`, `ScheduleDay` or any response an employee can read.
```ts
// manage.ts
export async function listShiftGrace(client, actor): Promise<{ shiftId: string, name: string, startTime: string, graceMinutes: number }[]> // operator
export async function setShiftGrace(client, actor, input: { shiftId: unknown, graceMinutes: unknown }): Promise<{ shiftId: string, graceMinutes: number }>
  // operator; writes schedule_audit action 'shift.grace', detail {from, to}
// schedule.ts
export type TeamDay = { kind: DayKind, startTime: string | null, graceMinutes: number }
export async function teamToday(client, actor, date: string): Promise<Record<string, TeamDay>> // operator; every employee listReadableEmployees returns (limit 100)
```
HTTP added to `scheduleApi`: GET `schedule/today?date=` → `{team: Record<employeeId, TeamDay>}`; GET `schedule/grace` → `{shifts}`; POST `schedule/shifts/:shiftId/grace` `{graceMinutes}`.

Web: `apps/web/app/admin/digest.ts` `digest(roster, attendance, onLeave, today, team: Record<string, TeamDay>)`. A person whose `kind` is not `WORKING` is left out; `off` is true when nobody is working. Late = minutes after `startTime` > `graceMinutes`. `SHIFT_START`, `GRACE`, `isWeeklyOff` are removed.

## 4. Documents: `features/documents`
Migration `001_documents.sql`:
- `document_types(code text PK, label text, required boolean, hr_only boolean, sort smallint)` seeded: `AADHAAR` Aadhaar card (required), `PAN` PAN card (required), `BANK_PASSBOOK` Bank passbook photo (required), `ADDRESS_PROOF` Address proof (required), `OFFER_LETTER` (hr_only), `APPOINTMENT_LETTER` (hr_only), `EDUCATION`, `OTHER`.
- `employee_documents(id uuid PK, employee_id → access_employees, type → document_types, storage_path text UNIQUE, file_kind text NULL CHECK pdf|jpeg|png, status text CHECK UPLOADING|PENDING|VERIFIED|REJECTED|REPLACED default UPLOADING, expires_on date, reason text, uploaded_by uuid, created_at, decided_by uuid, decided_at)`. `REJECTED` needs a reason. One `PENDING|VERIFIED` row per employee and type, except `EDUCATION` and `OTHER` (partial unique index). A trigger refuses any status change away from `VERIFIED` without a non-blank `reason`.
- `document_audit(id bigint identity PK, document_id → employee_documents, actor_employee_id uuid, action text CHECK UPLOAD|VIEW|VERIFY|REJECT|REPLACE, note text, created_at)`.

`features/documents/documents.ts`:
```ts
export type DocumentType = { code: string, label: string, required: boolean, hrOnly: boolean }
export type EmployeeDocument = { id: string, employeeId: string, type: string, status: 'PENDING'|'VERIFIED'|'REJECTED'|'REPLACED',
  fileKind: 'pdf'|'jpeg'|'png', expiresOn: string | null, reason: string | null, createdAt: string, decidedAt: string | null }
export async function requiredDocumentsStatus(client, employeeIds: string[]): Promise<Map<string, { required: number, verified: number, missing: string[] }>> // no auth
```
Access: an employee lists and views only their own files (including `hr_only` letters HR uploaded for them) and uploads only non-`hr_only` types. Operators upload any type for anyone, list, view, verify and reject. Every operator view of someone else's file writes a `VIEW` audit row before the link is issued. Signed upload links are created without `x-upsert`, so a confirmed object cannot be overwritten through its old link. Uploading a type that already has a `PENDING|VERIFIED` row marks the old one `REPLACED` (needs `replaceNote` when it was `VERIFIED`) and audits `REPLACE`.

`features/documents/http.ts` → `documentsApi`, under `/api/documents/`:
| Method path | Body | Response |
|---|---|---|
| GET `types` | | `{types: DocumentType[]}` |
| POST `types/:code` | `{required}` | `DocumentType` (operator) |
| GET `me` | | `{documents: EmployeeDocument[]}` |
| GET `employee/:employeeId` | | `{documents}` (self or operator) |
| POST `uploads` | `{employeeId, type, expiresOn?, replaceNote?}` | `{documentId, uploadUrl}` |
| POST `:id/confirm` | `{}` | `EmployeeDocument` |
| POST `:id/view` | `{}` | `{url}` (60 s) |
| POST `:id/decision` | `{status:'VERIFIED'\|'REJECTED', reason?}` | `EmployeeDocument` (operator) |
| GET `review` | | `{documents: (EmployeeDocument & {displayName})[]}` pending, operator |
| GET `expiring?days=30` | | `{documents: (EmployeeDocument & {displayName})[]}` verified, operator |

Errors: `400 invalid_type`, `400 invalid_expiry`, `400 note_required`, `403` for others' files, `409 not_pending`, `422 invalid_file`.

## 5. Onboarding: `features/onboarding`
Migration `001_onboarding.sql`:
- `onboarding_policies(version integer identity PK, body text CHECK length 1..20000, created_by uuid, created_at)`.
- `onboarding_employees(employee_id uuid PK → access_employees, active boolean default true, started_by uuid, started_at, policy_version integer → onboarding_policies NULL, policy_accepted_at timestamptz NULL, completed_by uuid NULL, completed_at timestamptz NULL)`; policy version and accepted time are set together.

Steps, in order: `details` (`profileFacts.hasDetails`), `documents` (`requiredDocumentsStatus` verified = required), `photo` (`profileFacts.hasPhoto`), `face` (`kiosk_face_registrations.registered_at IS NOT NULL`, read-only SQL), `policy` (accepted), `complete` (Admin completed). Only `policy` and `complete` are stored.
```ts
export type StepId = 'details'|'documents'|'photo'|'face'|'policy'|'complete'
export type OnboardingStatus = { employeeId: string, displayName: string, startedAt: string, completedAt: string | null,
  steps: { id: StepId, done: boolean }[], doneCount: number, total: 6, missingDocuments: string[] }
```
`features/onboarding/http.ts` → `onboardingApi`, under `/api/onboarding/`:
| Method path | Body | Response |
|---|---|---|
| GET `me` | | `{onboarding: OnboardingStatus \| null}` (null when off) |
| GET `policy` | | `{policy: {version, body} \| null}` |
| POST `me/accept-policy` | `{version}` | `OnboardingStatus`; `409 policy_changed` when not the latest |
| POST `policy` | `{body}` | `{version}` (Admin) |
| GET `people` | | `{people: OnboardingStatus[]}` active and not complete (Admin) |
| POST `:employeeId/start` · `:employeeId/stop` | `{}` | `OnboardingStatus` / `{ok}` (Admin) |
| POST `:employeeId/complete` | `{}` | `OnboardingStatus`; `409 steps_incomplete` until steps 1–5 are done (Admin) |

## 6. Work from home and field work: `features/attendance` + `apps/mobile`
Process: Management approves by email → an ADMIN, or the person's reporting manager, switches the option on and allocates day credits → the employee applies for one or more days (today included) → the reporting manager approves day by day, from the Admin tools on Home (`access_reviews`: else the company default manager, else HR/Admins; never their own) → on an approved day the employee checks in and out from the phone with location.

Migration `004_wfh.sql`:
- `access_employees.wfh_enabled`, `field_enabled` (default false).
- `attendance_field_credits(id, employee_id, kind WFH|FIELD, amount <> 0, reference 1..500, granted_by, created_at)`: a ledger; negative takes credits back.
- `attendance_field_requests(id, employee_id, kind, work_date, note, status PENDING|APPROVED|REJECTED|CANCELLED, reason, decided_by, decided_at, created_at)`; one pending or approved per employee and date. One row per day.

Migration `005_wfh_batches.sql`: `batch_id` groups the days applied for together (a single day's `batch_id` is its own `id`). Decision and cancel take the batch id.

Migration `006_wfh_half_day.sql`: `attendance_field_requests.portion` `FULL|FIRST_HALF|SECOND_HALF` (default `FULL`, same names as leave; FIRST_HALF is the morning, SECOND_HALF the afternoon). A row is still one date. Apply this migration before deploying code that reads `portion`; the default keeps older code working.

Rules:
- 1 credit = 1 day, no expiry; a half day uses half a credit, so a balance can be 2.5. Balance = ledger sum − approved requests − pending requests dated today or later (half days count 0.5). Admin still allocates whole credits.
- Apply for today up to 60 days ahead (at most 31 days in one application), working days only, not on a full-day leave. All days are accepted or none.
- Half days: `portion` on the application applies to every day in it (default `FULL`; anything else `400 invalid_portion`). Still one request per employee and date, whichever portion, so first half plus second half of one day is applied for as a full day. Half-day leave blocks only the same half (`409 on_leave`); full-day leave blocks any portion. An approved half day for today opens the phone check-in like a whole day (the server does not tie punches to the half); the other half is worked on site and punched at the kiosk. Decide, cancel and credit return work per day as before.
- Decide by batch: APPROVE approves every pending day except those in `skip`, which are rejected; REJECT rejects every pending day. A message (`reason`) is required whenever any day is rejected, never to approve. The reporting manager (`access_manager_reports`) may decide, and HR (with MFA) or Admin of the company. They may also reject approved days nobody has attended (all, or those in `dates`). No self-decision. A rejected day returns its credit.
- Lists: `scope=pending` (has a pending day: the Admin queue), `open` (pending, approved days still ahead, or decided in the last 48 h: the employee's list), `history` (the rest, last 90 days), `decided` (every request with no pending day, last 90 days: the Admin History screen, so an approved request with days still ahead stays findable).
- Switching an option off rejects its pending and future requests.
- Only an approved request for today allows a punch. `work_type` and `attendance_field_grants` are no longer read.

Migration `003_field.sql`: `attendance_field_punches(punch_id → attendance_punches, latitude, longitude, accuracy_m, fix_at, flags text[], reviewed_by, reviewed_at, review_note)`.

A field punch goes through the existing `recordPunch` (ordering, 120 s check-out guard, audit, outbox, WhatsApp stay the same) with `deviceId = FIELD_DEVICE_ID = '0f1e1d00-0000-4000-8000-00000000f1e1'`, `challengeId = requestId`, `proofDigest = digestPunchEvidence({latitude, longitude, accuracyM, fixAt})`, `siteId` = the employee's first active site, then inserts its `attendance_field_punches` row. Location is captured at check-in and check-out only. Flags, never rejections: `STALE_FIX` (fix older than 120 s or more than 30 s in the future), `IMPOSSIBLE_JUMP` (over 50 m/s from the previous field punch), `REPEATED_FIX` (same 6-decimal coordinates as one of the last 5 field punches), `LOW_ACCURACY` (over 200 m), `BROWSER_LOCATION` (no app plugin). `mock: true` → `422 mock_location`.

`features/attendance/http.ts` → `fieldApi`, under `/api/field/` (shapes are the exported types in `field.ts`):
| Method path | Body | Response |
|---|---|---|
| GET `me` | | `FieldMe` `{access, portion, options: [{kind, balance}], toDecide}`; `portion` is which part of today the approved request covers |
| GET `marks?from=&to=` | | `{marks: {employeeId: {date: 'WFH'\|'FIELD'}}, halves: {employeeId: {date: 'FIRST_HALF'\|'SECOND_HALF'}}}` approved days only (max 62 days), for the house icon / WFH tag next to names; `halves` lists only half days; same visibility as `requests` (operator: company, manager: reports, else self) |
| GET `days` | | `{days: DayInfo[]}` the next 60 days for the apply calendar: `open`, `off`, `holiday`, `leave` or `requested` |
| GET `requests?scope=pending\|open\|history\|decided` | | `{requests: FieldRequest[]}` one per application (`id` = batch id, `days: [{date, status, portion}]`, `status` incl. `PARTIAL`); own, people this reader reviews (`access_reviews`), or, except for `pending`, the company for HR/Admin. Only the reviewer decides a pending request |
| POST `requests` | `{kind, workDates: string[], portion?: 'FULL'\|'FIRST_HALF'\|'SECOND_HALF', note}` (`workDate` for one day also works; `portion` defaults to `FULL`) | `{id}` |
| POST `requests/:id/decision` | `{decision: 'APPROVE'\|'REJECT', skip?: string[], dates?: string[], reason?}` | `{ok}` |
| POST `requests/:id/cancel` | `{}` | `{ok}` (own; cancels the days still pending) |
| GET `requests?scope=person&employeeId=` | | `{requests}` everything that person ever applied for (Admin, same company) |
| POST `requests/:id/override` | `{date, decision: APPROVE\|REJECT, reason}` | `{ok}` one day, whatever was decided before, past or attended (Admin; never own); credits may go below zero |
| GET `employees/:id` | | `FieldSettings` (Admin) |
| POST `employees/:id/enabled` | `{kind, enabled}` | `FieldSettings` (Admin) |
| POST `employees/:id/credits` | `{kind, amount, reference}` | `FieldSettings` (Admin) |
| POST `punches` | `{requestId, action, latitude, longitude, accuracyM, fixAt, mock}` | `{receipt, flags}` |
| GET `punches?from&to` | | `{punches: FieldPunch[]}` own, or all for Admin |
| POST `punches/:punchId/review` | `{note}` | `{ok}` (Admin) |

Errors: `403 not_enabled`, `400 invalid_portion`, `409 no_credits`, `409 balance_below_zero`, `400 date_out_of_window`, `400 not_working_day`, `409 on_leave`, `409 date_already_requested`, `409 already_decided`, `409 already_attended`, `409 date_passed`, `403 field_not_allowed`.

Employee app bridge (`apps/mobile`, custom Capacitor plugin `EltLocation`, Android `LocationManager`, no extra dependency): `Capacitor.Plugins.EltLocation.current()` → `{latitude, longitude, accuracyM, fixAt, mock}`; it asks for fine-location permission, asks GPS, network and fused sources together (first fix within 100 m, else the best after 20 s), and rejects with `'permission_denied'`, `'location_off'` or `'location_timeout'`. Inside an app build without the plugin (before 1.1) the page says to install the latest app; in a browser it uses the browser's location, flagged `BROWSER_LOCATION`.

## 7. Web components (each builder owns its files; mount points are listed per wave in the coordinator's plan)
| File | Export |
|---|---|
| `apps/web/app/Avatar.tsx` | `Avatar({name, photoUrl, size?})`: photo in a circle, else initials |
| `apps/web/app/profile/page.tsx` | `/profile` page |
| `apps/web/app/admin/Birthdays.tsx` | `Birthdays({people: DirectoryEntry[]})`: "Birthdays this week", cake icon on the day, nothing when empty |
| `apps/web/app/profile/Documents.tsx` | `Documents({employeeId, operator})` |
| `apps/web/app/admin/DocumentsReview.tsx` | `DocumentsReview()` |
| `apps/web/app/admin/ExpiringDocs.tsx` | `ExpiringDocs()`: nothing when empty |
| `apps/web/app/field/page.tsx` | `/field` page: check in/out, calendar apply, pending and upcoming, History |
| `apps/web/app/field/FieldCard.tsx` | `FieldCard()`: Home card, the shared `TodayCard` on an approved day, else an apply link; nothing without an enabled option |
| `apps/web/app/field/marks.tsx` | `useFieldMarks(from, to)`, `FieldMark` (house/pin icon on attendance record rows), `FieldTag` (superscript WFH/FIELD in People, profile, request names) |
| `apps/web/app/field/TodayCard.tsx` | `TodayCard`: clock, state, check-in/out times and the one big button; used by Home and the field page |
| `apps/web/app/admin/FieldQueue.tsx` | `FieldQueue({requests, onChanged})` Admin per-day decisions; `FieldHistory()` |
| `apps/web/app/admin/FieldPunches.tsx` | `FieldPunches()` requests link and flagged review |
| `apps/web/app/admin/FieldSettings.tsx` | `FieldSettings({employeeId})` Admin switches and credits on a person's page |
| `apps/web/app/onboarding/OnboardingProgress.tsx` | `OnboardingProgress()`: Home bar "N of 6 done", nothing when off |
| `apps/web/app/onboarding/page.tsx` | `/onboarding` checklist and policy accept |
| `apps/web/app/admin/OnboardingRow.tsx` | `OnboardingRow()` on the People and access screen |
| `apps/web/app/admin/PolicyEditor.tsx` | `PolicyEditor()` |

## 8. Employee management: `features/access`
Operators (HR with MFA, or ADMIN) manage employees. Making someone admin, or removing an admin, stays Admin-only (`promoteAdmin`, `demoteAdmin`: `POST /api/admin/employees/:id/promote` · `/demote`, which gives back an earlier HR role and returns `{employeeId, role}`; never yourself). `GET /api/profile/acting` returns `{me, people}`: the people the reader may apply for or correct (Admin: company; reporting manager: their team). Every change below writes one `access_employee_audit` row.

Migration `006_employee_admin.sql`:
- `access_employees.work_type text NOT NULL DEFAULT 'OFFICE' CHECK (work_type IN ('OFFICE','FIELD','WFH'))`.
- `access_employee_audit(id bigint identity PK, employee_id uuid → access_employees, actor_employee_id uuid, action text CHECK length 1..40, detail jsonb NOT NULL DEFAULT '{}', created_at timestamptz DEFAULT clock_timestamp())`. Actions: `employee.update`, `employee.email`, `employee.deactivate`, `employee.reactivate`. `detail` holds changed field names and old/new values, never documents or biometric data.

`features/access/employees.ts`:
```ts
export const WORK_TYPES = ['OFFICE','FIELD','WFH'] as const
export type WorkType = typeof WORK_TYPES[number]
export type EmployeeRow = { employeeId: string, employeeCode: string, displayName: string, department: Department | null,
  jobTitle: string | null, workType: WorkType, active: boolean, photoUrl: string | null }
export type EmployeeDetail = EmployeeRow & { email: string | null, whatsappNumber: string | null, birthDate: string | null,
  operatorRole: 'HR' | 'ADMIN' | null, faceRegistered: boolean, createdAt: string | null,
  history: { action: string, actorName: string | null, at: string, detail: Record<string, unknown> }[] } // latest 20 audit rows
export async function listEmployees(client, actor, input: { q?: unknown, status?: unknown /* 'active'|'inactive'|'all', default active */,
  department?: unknown, offset?: unknown }): Promise<{ employees: EmployeeRow[], total: number }> // operator; 50 per page; q matches name, code, email or number (case-insensitive); ordered by name; one signDownloads call for photos
export async function readEmployee(client, actor, employeeId): Promise<EmployeeDetail>          // operator; works for inactive employees too
export async function updateEmployee(client, actor, employeeId, input: { displayName?, whatsappNumber?, workType?, department?, jobTitle?, birthDate? }): Promise<EmployeeDetail>
  // operator; omitted = unchanged; displayName 1..120 trimmed; whatsappNumber E.164 '+<digits>' (accept spaces/dashes and a 10-digit Indian number → '+91…'), null/'' clears; reuse profile.ts validation for department, jobTitle, birthDate
export async function changeEmployeeEmail(client, actor, employeeId, email: unknown): Promise<EmployeeDetail>
  // operator; valid email; updates the Supabase sign-in email through platform/supabase-admin.ts, then access_signup_requests.email
export async function setEmployeeActive(client, actor, employeeId, input: { active: unknown, reason: unknown }): Promise<EmployeeDetail>
  // operator; reason 1..500 required; cannot deactivate yourself (400 cannot_deactivate_self); only an ADMIN may deactivate an ADMIN (403)
```
Deactivated = `access_employees.active = false`. Existing checks already refuse sign-in actions and kiosk punches for inactive employees and leave them out of readable lists; history stays. `requestSignup` returns `{state:'deactivated'}` for an account linked to an inactive employee, and the portal shows "Your account has been deactivated. Contact HR."

`platform/supabase-admin.ts` (server-only, same env as storage): `updateAuthEmail(userId: string, email: string): Promise<void>` → `PUT {NEXT_PUBLIC_SUPABASE_URL}/auth/v1/admin/users/{userId}` with `{email, email_confirm: true}`, headers like storage. The Supabase user id is `access_subject_links.auth_subject`. Missing key → `503 auth_admin_unavailable`; Supabase 422 (email taken) → `409 email_taken`.

Routes in `profileApi`'s module, new prefix `employees-admin` (`/api/employees-admin/`): GET `` (query `q,status,department,offset`) → `{employees,total}`; GET `:id` → `EmployeeDetail`; POST `:id` → update; POST `:id/email` `{email}`; POST `:id/active` `{active, reason}`.

`EmployeeDetail.managerId` and `updateEmployee({managerId})` set the one active reporting manager (same company, not self, null clears; `400 invalid_manager`; audit `employee.manager`). A reporting manager may list and read their own people here (`birthDate` null, `history` empty) and nothing else; they change their team through `GET /api/profile/team/choices` and `POST /api/profile/team/:employeeId {managerId}`: hand over their own person, or take on someone without a manager. `EmployeeDetail.reports` lists the active people this person is the manager of, the default manager's included. Only that manager sees and decides the person's leave and corrections (`access_reviews`, migration `011_default_manager.sql`); with none set it is the company's `access_companies.default_manager_id` (returned as `EmployeeDetail.defaultManager` and `defaultManagerId`), and with neither, or for the default manager's own requests, that company's HR and Admins. `workType` is retired: stored and accepted, but it no longer allows any punch.

## 9. Live updates: `features/live`

Data never travels over Realtime. The database sends a signal `{kind}` after commit; the browser re-reads that section through the normal API, so authorization stays in our API.

**Kinds**: `punch`, `leave`, `correction`, `signup`, `face`, `document`, `onboarding`, `field`.

**Topics** (Supabase Realtime broadcast, private channels, event name `changed`):
- `ops`: every signal. Joinable by an auth user whose active subject link points at an active employee with an active `access_operator_roles` row (HR or ADMIN; no aal check, signals carry no data).
- `user:<auth uid>`: signals about that person's own records. Joinable only by that auth user (`auth_subject` in `access_subject_links` is the Supabase user id).

**Migration `features/live/migrations/001_live.sql`** (applied last; `scripts/migrate.ts` lists `live` after `onboarding`):
- Schema `elt_live` (not exposed through the Data API). `REVOKE ALL ON SCHEMA elt_live FROM PUBLIC`; `GRANT USAGE` to `authenticated` only if that role exists.
- `elt_live.signal(kind text, employee uuid)`, SECURITY DEFINER, `SET search_path = public, pg_temp`: does nothing unless `to_regprocedure('realtime.send(jsonb,text,text,boolean)')` exists; otherwise `EXECUTE` `realtime.send(jsonb_build_object('kind', kind), 'changed', 'ops', true)` and the same to `'user:' || auth_subject` for each active subject link of `employee`.
- `elt_live.changed()` generic trigger: `TG_ARGV[0]` = kind; employee id = `(to_jsonb(coalesce(NEW, OLD)) ->> 'employee_id')::uuid`. AFTER INSERT OR UPDATE OR DELETE, FOR EACH ROW, on: `attendance_punches` (punch), `leave_requests` (leave), `correction_days` (correction), `correction_requests` (correction), `access_signup_requests` (signup), `kiosk_face_enrollment_requests`, `kiosk_face_registrations`, `kiosk_face_reregistration_requests` (face), `employee_documents` (document), `onboarding_employees` (onboarding).
- `elt_live.can_join(topic text, uid text) RETURNS boolean`, SECURITY DEFINER, STABLE: `topic = 'user:' || uid` OR (`topic = 'ops'` AND operator check above). EXECUTE granted to `authenticated` when it exists.
- Only when `to_regclass('realtime.messages')` exists (in a DO block with EXECUTE): `CREATE POLICY elt_live_join ON realtime.messages FOR SELECT TO authenticated USING (extension = 'broadcast' AND elt_live.can_join(realtime.topic(), (SELECT auth.uid())::text))`. Nobody may send from the browser: no INSERT policy.
- Signals are row-level and may repeat within one transaction; the client coalesces them.

**Client** (`apps/web/app/AppShell.tsx`):
- Once the account is approved and a token exists, `auth.realtime.setAuth(token)` and join `user:<session.user.id>`, plus `ops` when `operator`, each with `{ config: { private: true } }`, listening for broadcast event `changed`. Re-auth when the token renews; remove the channels on sign out or unmount.
- `export function useLive(kinds: LiveKind[], reload: () => void, minGapMs = 3000)`: runs `reload` after a matching signal, at most once per `minGapMs` (a trailing call covers signals that arrive inside the gap). Before calling `reload`, empty the short-lived GET cache so the re-read is fresh.
- Sections reload only their own data: nothing else on the page refetches or flickers, and no loading text shows during a live reload.
