# ELT Attendance code map

An index: find the file here, read the detail in that folder's `README.md`, and the rules between parts in `contracts/`. `npm run check:codemap` fails when a file named here is gone or a source file is not named. File names are relative to the heading they sit under.

One backend, database and kiosk APK serve two companies, ELT and GROWBRO (Growbro.ai).

## How it fits together

- **Kiosk punch:** the kiosk app → `/api/kiosk/*` (`platform/api.ts`) → `features/biometrics/server.ts` checks the device and face → `features/attendance/attendance.ts` commits punch, audit and outbox row → `platform/whatsapp.ts` sends the message.
- **Portal and phone app:** `apps/web/app/*` → `api()` in `apps/web/app/AppShell.tsx` → `/api/*` → the feature's HTTP module → its module → PostgreSQL. `apps/mobile` is a shell around the same portal that adds location.
- **Work from home / field work:** Admin records management's approval and adds day credits → employee applies → reporting manager approves → check in and out on that day only.
- **Live reload:** a database trigger sends `{kind}` → `useLive` (same file) re-reads that section through the normal API.

## Contracts

| Contract | Covers |
| --- | --- |
| `contracts/kiosk.md` | Punches, receipts, signed kiosk requests |
| `contracts/face-enrollment.md` | Face registration and HR reset |
| `contracts/people.md` | Profile, documents, onboarding, work from home / field work, grace, live updates, employee management |

## API prefixes

| `/api/…` | Served by |
| --- | --- |
| `kiosk`, `me/face-enrollment`, `hr`, `signup`, `admin`, `employees` | `platform/api.ts` |
| `profile`, `employees-admin` | `features/access/http.ts` |
| `field` | `features/attendance/http.ts` |
| `leave` | `features/leave/http.ts`, through `apps/web/app/api/leave/` |
| `corrections` | `features/corrections/http.ts` |
| `documents` | `features/documents/http.ts` |
| `onboarding` | `features/onboarding/http.ts` |
| `reports` | `features/reports/http.ts` |
| `schedule` | `features/schedule/http.ts` |

## Commands

- `npm ci` then `npm run check`: codemap, typecheck, feature and integration tests, build, portal and password-reset tests.
- `npm run test:features` · `npm run test:integration` · `npm run test:portal` · `npm run test:password-reset`
- `npm run dev` (portal) · `npm run migrate` · `npm run whatsapp` · `npm run mobile:sync`
- `npm run dev` reads the root `.env.local` first. Check which database it names before using it.
- Tests sit beside the code as `*.test.ts`; cross-feature and portal tests are in `tests/`.
- Android kiosk unit tests, from `apps/android/`: `.\gradlew.bat :app:testDebugUnitTest`

## Change X, open Y

| To change | Open |
| --- | --- |
| Punch rules (order, check-out guard) | `features/attendance/attendance.ts`, `contracts/kiosk.md` |
| Face matching and punch evidence | `features/biometrics/server.ts`, `features/biometrics/protocol.ts`, `apps/android/app/src/main/java/com/elt/attendance/kiosk/Capture.kt` |
| Face registration | `features/biometrics/self-service.ts`, `contracts/face-enrollment.md` |
| Kiosk screens and messages | `apps/android/app/src/main/java/com/elt/attendance/kiosk/KioskActivity.kt` |
| Sign-in, roles, companies | `features/access/access.ts`, `apps/web/app/AppShell.tsx` |
| Employee records, reporting manager | `features/access/employees.ts`, `features/access/profile.ts`, `apps/web/app/admin/employee/page.tsx` |
| Home screen | `apps/web/app/Home.tsx` |
| Attendance history | `apps/web/app/history/page.tsx`, `apps/web/app/history/DayRow.tsx` |
| Corrections | `features/corrections/corrections.ts`, `apps/web/app/corrections/page.tsx` |
| Password reset | `apps/web/app/reset-password/page.tsx`, `apps/web/app/reset-password/recovery.ts` |
| Leave rules | `features/leave/leave.ts`, `features/leave/PAYROLL-DECISIONS.md` |
| Shifts, holidays, grace | `features/schedule/schedule.ts`, `features/schedule/manage.ts` |
| Monthly report and deductions | `features/reports/report.ts` |
| Employee documents | `features/documents/documents.ts`, `apps/web/app/profile/Documents.tsx`, `apps/web/app/admin/DocumentsReview.tsx` |
| Onboarding | `features/onboarding/onboarding.ts`, `apps/web/app/onboarding/page.tsx`, `apps/web/app/admin/OnboardingRow.tsx`, `apps/web/app/admin/PolicyEditor.tsx` |
| Work from home and field work | `features/attendance/field.ts`, `apps/web/app/field/page.tsx`, `apps/web/app/field/FieldCard.tsx`, `apps/web/app/admin/FieldSettings.tsx`, `apps/web/app/admin/FieldPunches.tsx`, `apps/mobile/android/app/src/main/java/com/elt/attendance/portal/EltLocationPlugin.java` |
| WhatsApp messages | `platform/whatsapp.ts`, `scripts/schedule-whatsapp.sql` |
| Live screen updates | `features/live/migrations/`, `apps/web/app/AppShell.tsx` |
| Admin home | `apps/web/app/admin/page.tsx`, `apps/web/app/admin/digest.ts` |
| API routing | `platform/api.ts` |
| Database schema | the feature's migrations folder, then `scripts/migrate.ts` |
| Brand name, logo, colours | `apps/web/app/brand.ts`, `apps/web/app/styles.css` |
| Deployment and secrets | `DEPLOYMENT.md` |

## Rules that must not break

- A check-out within 120 s of check-in is refused, on the database clock. IN/OUT order resets each IST day.
- A punch face match needs at least 0.50 and a 0.10 lead over the runner-up. Registration calls a face a duplicate at 0.65. Server and kiosk values change together.
- Punch times are the server's. The kiosk shows success only after reading a committed receipt.
- Each employee has one encrypted face template. Only an HR reset retires it. Registration never creates a punch.
- HR and Admin see and change only their own company.
- Original punches are never edited; corrections sit on top. Suspicious field punches are flagged, not deleted.
- Employees never see late grace.
- Only an ADMIN adds work from home / field work credits, against a management approval. A punch from the phone needs an approved request for that day.
- An applied migration is never edited (`scripts/migrate.ts` checks checksums); add a new file.
- Never log credentials or biometric data. Keep the template encryption key.

## Features

### features/access

Employees, sign-up, companies, roles, site assignments, profiles.
`access.ts` · `employees.ts` · `profile.ts` · `http.ts` · `provision.ts`

### features/attendance

The authoritative punch transaction, receipts, and work from home / field work (credits, approval, punches).
`attendance.ts` · `field.ts` · `http.ts` · `run-tests.mjs`. Credit and request tables: `migrations/004_wfh.sql`.

### features/biometrics

Device evidence, encrypted templates, self-service registration, HR reset.
`server.ts` · `self-service.ts` · `protocol.ts` · `integrity.ts` · `provision.ts` · `audit-faces.ts` · `face-enrollment-preview.js` (storyboard only)

### features/corrections

Employee corrections to a day, with a monthly limit.
`corrections.ts` · `http.ts`

### features/documents

Employee documents in private storage, with review.
`documents.ts` · `http.ts`

### features/leave

Paid, unpaid, half-day, short and optional-holiday leave.
`leave.ts` · `http.ts` · `provision-work-date.ts`

### features/live

Data-free Realtime signals so open screens reload. SQL only: `migrations/`.

### features/onboarding

Per-employee onboarding checklist and policy acceptance.
`onboarding.ts` · `http.ts`

### features/reports

Monthly attendance report card and payable days.
`report.ts` · `http.ts`

### features/schedule

Shifts, assignments, holiday calendars, late grace. Unassigned employees get the General Shift.
`schedule.ts` · `manage.ts` · `http.ts` · `import-calendar.ts` · `provision-assignment.ts`

## Shared code

### platform

`api.ts` · `kiosk.ts` · `auth.ts` · `http.ts` · `db.ts` · `storage.ts` · `supabase-admin.ts` · `whatsapp.ts` · `whatsapp-http.ts` · `whatsapp-cli.ts`

### scripts

`migrate.ts` · `test-features.ts` · `check-codemap.mjs` · `dev-web.mjs` · `dev-db.mjs` · `schedule-whatsapp.sql`

## Apps

### apps/web

Next.js employee and admin portal. `next.config.mjs`

### apps/web/app

- Shell: `layout.tsx` · `page.tsx` · `AppShell.tsx` · `Home.tsx` · `brand.ts` · `dates.ts`
- Parts: `Avatar.tsx` · `DutyStreams.tsx` · `PullHint.tsx` · `PullToRefresh.tsx` · `ResetRequest.tsx` · `SecondFactor.tsx` · `Toast.tsx`
- Pages: `corrections/page.tsx` · `history/page.tsx` · `history/DayRow.tsx` · `leave/page.tsx` · `leave/LeavePortal.tsx` · `profile/page.tsx` · `profile/Documents.tsx` · `report/page.tsx` · `schedule/page.tsx` · `schedule/SchedulePortal.tsx` · `settings/page.tsx`
- Field and onboarding: `field/page.tsx` · `field/FieldCard.tsx` · `onboarding/page.tsx` · `onboarding/OnboardingProgress.tsx`
- Password reset: `reset-password/page.tsx` · `reset-password/recovery.ts`
- Admin: `admin/page.tsx` · `admin/employee/page.tsx` · `admin/digest.ts` · `admin/people-types.ts` · `admin/Birthdays.tsx` · `admin/DocumentsReview.tsx` · `admin/ExpiringDocs.tsx` · `admin/FieldPunches.tsx` · `admin/FieldSettings.tsx` · `admin/OnboardingRow.tsx` · `admin/PeopleList.tsx` · `admin/PolicyEditor.tsx`
- API: `api/[...path]/route.ts` · `api/internal/whatsapp/route.ts` · `api/leave/balance/route.ts` · `api/leave/requests/route.ts` · `api/leave/requests/[id]/decision/route.ts` · `api/leave/requests/[id]/attachment/route.ts` · `api/leave/requests/[id]/attachment/confirm/route.ts`

### apps/android/app/src/main/java/com/elt/attendance/kiosk

The Android kiosk.

- Screens: `KioskActivity.kt` · `KioskUi.kt`
- Camera and face: `Capture.kt` · `FaceEngine.kt`
- Punch: `PunchWindow.kt` · `PendingPunch.kt` · `Transport.kt`
- Setup and registration: `LocalDeviceSetup.kt` · `SetupPolicy.kt` · `EnrollmentPolicy.kt` · `EnrollmentRecovery.kt`
- Voice: `KioskVoicePlayer.kt` · `PunchVoice.kt` · `VoiceGuidance.kt`

### apps/android/tools

`generate-kiosk-voice.mjs` builds the Hindi voice clips.

### apps/mobile

Capacitor shell that loads the deployed portal. `capacitor.config.ts`

### apps/mobile/android/app/src/main/java/com/elt/attendance/portal

`MainActivity.java` · `EltLocationPlugin.java`
