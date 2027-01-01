# ELT Attendance code map

An index: find the file here, read the detail in that folder's `README.md`, and the rules between parts in `contracts/`. `npm run check:codemap` fails when a file named here is gone or a source file is not named. File names are relative to the heading they sit under.

One backend, database and kiosk APK serve two companies, ELT and GROWBRO (Growbro.ai).

## How it fits together

- **Kiosk punch:** the kiosk app → `/api/kiosk/*` (`platform/api.ts`) → `features/biometrics/server.ts` checks the device and face → `features/attendance/attendance.ts` commits punch, audit and outbox row → `platform/whatsapp.ts` sends the message.
- **Portal and phone app:** `apps/web/app/*` → `api()` in `apps/web/app/AppShell.tsx` → `/api/*` → the feature's HTTP module → its module → PostgreSQL. `apps/mobile` is a shell around the same portal that adds location.
- **Work from home / field work:** Admin records management's approval and adds day credits (only there, never at approval) → employee applies for one or more days on a calendar, each day with its own mode: pick the mode (Full day / 1st half / 2nd half), then tap days; the calendar looks like the Leave one (solid tile = full day, light tile = half, with the word under the date, in `--day-pick`), `PickSummary` below it lists mode, dates and days used and the body is `days:[{date,portion}]` (today included; a pending day holds a credit, a half day half of one). An Admin can apply for someone from `/field?for=<employeeId>` (needs a reason; the days are approved at once, with no date window and even when the option is off or credits run out: the balance goes below zero) → the reporting manager (else the default manager) approves from the Admin tools on Home or the Requests strip, skipping single days with a message, or rejects all; Admins change decided days through Override → on an approved day Home shows one work from home card (check in, on duty, check out) in place of the kiosk card; the phone saves its location. Pending and upcoming requests show by default, decided ones behind History.
- **Work from home markers:** `GET /api/field/marks` → `useFieldMarks` (`apps/web/app/field/marks.tsx`) → a house/pin icon in the hours pill of attendance rows (`apps/web/app/history/DayRow.tsx`, Admin records) and a superscript `WFH`/`FIELD` tag on names (People, person page, leave requests); a half day adds `½` and names the half in the tooltip (`halves` in the same response). A work from home person with no punch yet today reads "Not in", not "Absent".
- **Present breakdown:** Admin home → Present opens Office / Work from home (`apps/web/app/admin/PresentBreakdown.tsx`). `splitPresent` in `apps/web/app/admin/digest.ts` puts each present person in one place: Work from home if they have an approved work from home day today (from `useFieldMarks`; a half day stays there, tagged with the half), otherwise Office. Field work counts as Office and is tagged "Field work". It reloads on the same live `punch` and `field` signals as the rest of the page.
- **Short leave:** Date, From time and To time (native inputs) on `apps/web/app/leave/LeavePortal.tsx`; whole minutes, 2 h at most, one a day, never on a day with other leave, 8 h a month (`SHORT_LEAVE_MAX_HOURS`, `shortMinutesTaken` in `features/leave/leave.ts`; compare in minutes, the column holds rounded hours) → approved like other leave; the report counts it in minutes; print hours with `hoursText` (`apps/web/app/dates.ts`). It never covers a late arrival after the fact: once the person has checked in that day, their own request cannot start before that minute (`409 short_before_check_in`), and `features/reports/report.ts` lets it move the late cut-off only when it starts at or before shift start and was applied before the check-in. Only someone applying it for the person with a reason can excuse a late afterwards (see "Acting for someone").
- **Paid and unpaid leave:** a plain form: Leave type, Leave duration (Full day / First half / Second half, for one day), one date ("End date" makes it a range), "Add another date" for more dates or ranges in the same request; more than one day replaces the duration with one row per day, each with its own length; weekly offs, holidays (with their name) and days already asked for are listed in grey rows and not sent, and a day with one half taken offers the other half only (`taken` in the calendar). Nobody chooses paid or unpaid: `autoTypes` (`apps/web/app/leave/autoType.ts`) gives each month's paid leave to the first days and makes the rest unpaid; the same rows show each day's type and what it uses, with the total at the bottom (no balances on the Leave or Corrections form; a message appears only when a limit is reached) → `days:[{date,leaveType,portion}]` (up to 31) is one batch, one card, one decision. `GET /api/leave/balance` also returns `calendar` (day states, paid leave left per month); the server repeats every check: paid within the month's balance, unpaid only once that month's paid day is used or in the same request.
- **My requests (Leave and Regularize):** `apps/web/app/MyRequests.tsx` shows one line per request (days in `datesText` from `apps/web/app/dates.ts`, what, answer) for the month in `MonthBar` (`apps/web/app/MonthBar.tsx`, shared with History and the report), in one list or by week; a line opens to the reason, the answer, the attachment and Cancel leave. Test: `tests/request-dates.test.ts`.
- **Cancel leave:** "Cancel leave" in the employee's own request (tap its line), with a tick per day → `POST /api/leave/requests/<id>/cancel` `{dates?}` → `cancelLeave`: any day while pending, today and later once approved (past: 409 `leave_already_taken`); re-reads the status under a row lock, releases the paid day, sets the days to `CANCELLED` (they leave the batch when others stay) and logs it. A cancelled day without punches is Absent in the report. The reviewer gets a push when it was approved (`features/notifications/migrations/002_leave_cancelled.sql`).
- **Roles:** ADMIN and HR are stored in `access_operator_roles`. Reporting manager is not stored: whoever people report to (or the company's default manager) is one, for as long as that lasts (`isManagerSql` in `features/access/access.ts`). A reporting manager is an Admin for their own active people only: the same Home, records, report and person page (`manager` from `useAuth()` in `apps/web/app/AppShell.tsx`), leave, corrections, work from home and credits, shift timings, face approval and reset. On the server `listScope` limits lists and `authorizeAdminFor` / `manages` guard one person. They get no accounts, passwords, sign-in emails, deactivation, documents, onboarding, company settings, field punch locations or birth years. They hand their own people over and take on only people without a manager (`moveTeamMember` in `features/access/employees.ts`).
- **Who handles leave, corrections and work from home / field requests:** the SQL function `access_reviews(reviewer, employee)` (`features/access/migrations/011_default_manager.sql`) decides for lists, decisions and attachments: only the person's reporting manager; if none is set, the company's `access_companies.default_manager_id` (ELT: Rajul Jain); if that is empty too, or it is the default manager's own request, that company's HR and Admins. Managers without a role use "Team requests" on Leave and "To review" on Corrections.
- **Acting for someone:** Leave and Corrections show `PersonPicker` (`apps/web/app/PersonPicker.tsx`, people from `GET /api/profile/acting`) to whoever may act for others: an ADMIN for their company, a reporting manager (the default manager included) for their own people, never for themselves (`actsFor` in `features/access/access.ts`; others 403 `admin_only`, self 403 `self_decision_forbidden`). HR without ADMIN is not included. The screen sends `forEmployeeId` + `reason`, stays open, and lists that person's requests to change (`ChangeList` in `apps/web/app/admin/Override.tsx`). The person page ("Override" → "Apply for them") links to `/leave?for=`, `/corrections?for=` and `/field?for=<employeeId>`. The request is created APPROVED with the actor as decider and the reason recorded, outside date windows, the optional-holiday wait and the monthly corrections limit; the paid leave balance still applies. A short leave filed this way may start before the person's check-in and excuses that day's late in the report (the report tells it apart by the override decision written with the request, `byAdmin`). Leave: `applyForPaidLeave` writes a `leave_decisions` row (`is_override`); `GET /api/leave/requests?employeeId=` and `GET /api/leave/balance?employeeId=` read that person's. Corrections: `scope=person&employeeId=`. Work from home stays ADMIN only: `GET /api/field/days?employeeId=` is their calendar, credits are counted but may go below zero, and it returns to `/admin/employee?id=`.
- **Admin access:** People and access → Admins lists every admin; Add an admin → `POST /api/admin/employees/<id>/promote`, Remove → `.../demote` (`promoteAdmin`, `demoteAdmin` in `features/access/access.ts`: ADMIN only, same company, never yourself, so one admin always remains). Someone who was HR before gets HR back: `admin.grant` records the earlier role. Both land in the person's History (`admin.grant`, `admin.revoke`).
- **Assisted password reset:** someone who cannot receive the reset email picks "Ask your Admin" in `apps/web/app/ResetRequest.tsx` → `POST /api/password-reset/requests` (public, always 202; limits by salted hash, `features/access/reset.ts`) → an Admin issues from the request (`/api/password-reset/requests/:id/issue`: Supabase `generate_link` recovery, the 6-digit code is returned once) and reads it out after checking the person → the person opens `/reset-password`, enters email and code (`createCodeRecoveryFlow` in `apps/web/app/reset-password/recovery.ts`), sets a password, and meets the same MFA step. The Admin's Password panel (`apps/web/app/admin/ResetQueue.tsx`) lists pending requests; Approve shows the code once in a dialog with a countdown, held only in component state.
- **Signed-in person:** `PortalShell` reads `/api/me/face-enrollment` once and shares it as `me` (with `reloadMe`) through `useAuth()`; the top bar and Home both use it, so Home no longer fetches it.
- **Override:** "Override" on the person page (`apps/web/app/admin/Override.tsx`) → "Change a decision" lists every leave, correction and work from home / field day of that person, whatever its status or date. An ADMIN of the same company, or for leave and corrections also the reporting manager from those screens (never for themselves), approves, rejects, switches paid / unpaid or changes corrected times, one day at a time, always with a reason: `POST /api/leave/requests/:id/override`, `/api/corrections/days/:id/override`, `/api/field/requests/:id/override`. Each writes an `override.*` row to `access_employee_audit`, shown in the person's History. HR and managers keep the normal decision routes.
- **Corrections:** `GET /api/corrections/requests?scope=` `mine` returns the person's days of every status (the profile and the screen count them against the monthly limit; the screen lists them all by month in `MyRequests`) and `review` pending only (decided on Home, under Fixes, not on the Corrections screen); `decided`, `review&decided=1` and `person&employeeId=` (ADMIN/HR, or `actsFor`) return decided ones, each with original and corrected punches, `decidedBy` (name) and `decidedAt`. Choosing a date reads `GET /api/corrections/day?date=&employeeId=` and shows the times on record; only changed times are sent. Whoever `actsFor` allows, posting `forEmployeeId` + `reason`, files an already approved correction, past the monthly limit.
- **History → a form already filled:** the History tab (`apps/web/app/history/MonthDays.tsx` inside `Report mine`) opens on the whole month in one list; the button beside the download switches to weeks (`ViewMenu` in `apps/web/app/MonthBar.tsx`). A green summary card holds the figures and a column per day; its orange strip "n incomplete days · Regularize" narrows the list to them. Each day is a thin bar: a full bar is a full day, green is work, amber paid leave, red unpaid leave, pale yellow a day off, beige time missing, and the times stand under the ends of the work. `features/reports/day-shape.ts` holds the words, the bar and what can be done (`dayShape`, `dayFix`; tested in `tests/day-shape.test.ts` through `buildMonth`). A day with something to do has a short link under it ("Regularize", "Apply leave", "Apply short leave"); tapping the day opens a sheet with the same thing as a full button, the leave and regularization on that day, and every punch folded (`punches` in `GET /api/reports/month`). Missed punch → `/corrections?date=&in=&out=` (the page fills that day, takes a missing time from the shift via `GET /api/schedule/days/<id>`, focuses Reason); absent → `/leave?date=`; half day → `/leave?date=&type=PAID&portion=` (the half guessed from check-in: after noon = first half); left early → `/leave?date=&type=SHORT&start=&end=` from the check-out time, or half-day leave when a gap is over 2 h or the month's 8 h are used up. A late arrival gets no short-leave button: nothing covers a late day, and a person's own short leave cannot start before their check-in. On an approved work from home or field day (`away`) only missing times are offered, as a regularization. "Times are wrong?" always goes there. Nothing is offered today, on a day with something waiting for approval, or (leave) before the 1st of last month. The Monthly report draws one person's month the same way, with payable days first and the cuts below, and nothing to regularize. `DayRow` `regularize` still does the same on the old day rows.
- **Request History:** every Admin request panel has a History button (`apps/web/app/admin/RequestHistory.tsx`: one list of the last 90 days with who decided, when and why; `historyLoader` picks the read per panel: leave, corrections, WFH/Field, password). Face reset and Accounts keep no decided list, so their History says it comes later. Pending panels show pending items only.
- **Cliq status:** each person connects their own Zoho Cliq once (`apps/web/app/CliqConnect.tsx`, a full-screen ask until they do) → after a kiosk punch `runCliqPass` (`features/cliq/cliq.ts`) sets their Cliq status, retried every minute by `/api/internal/push`. Off until the `CLIQ_*` settings exist.
- **Notifications:** database triggers write `notifications` rows for every request, decision, override and manager change (`features/notifications/`) → Firebase push to the Android app when `FCM_SERVICE_ACCOUNT` is set: straight after the write (`apps/web/app/api/pushSoon.ts`), with a retry every minute (`/api/internal/push`). There is no list inside the app; `apps/web/app/push.ts` signs the phone up.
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
| `profile`, `employees-admin`, `password-reset` | `features/access/http.ts` |
| `field` | `features/attendance/http.ts` |
| `leave` | `features/leave/http.ts`, through `apps/web/app/api/leave/` |
| `corrections` | `features/corrections/http.ts` |
| `documents` | `features/documents/http.ts` |
| `onboarding` | `features/onboarding/http.ts` |
| `reports` | `features/reports/http.ts` |
| `schedule` | `features/schedule/http.ts` |
| `internal/whatsapp`, `internal/push` | `platform/whatsapp-http.ts`, through `apps/web/app/api/internal/` |
| `cliq` | `features/cliq/http.ts` |
| `notifications` | `features/notifications/http.ts` |
| `adminflow` | `features/adminflow/http.ts` (signed by AdminFlow, no portal token) |

## Commands

- `npm ci` then `npm run check`: codemap, typecheck, feature and integration tests, build, portal and password-reset tests.
- `npm run test:features` · `npm run test:integration` · `npm run test:portal` · `npm run test:password-reset`
- `npm run dev` (portal) · `npm run migrate` · `npm run whatsapp` · `npm run mobile:sync`
- `npm run walk`: the portal on a temporary database with a fake sign-in, at http://localhost:3005 (admin@, manager@, employee@walk.test, any password; every restart starts afresh with 12 fake people, sample days for this month and the last, and a few waiting requests). `WALK_HOST=<Wi-Fi address> npm run walk` serves it to phones on the same Wi-Fi; stop it with `GET http://127.0.0.1:54999/walk/stop`. Early in a month, `WALK_DAY=2026-12-30 WALK_BUILT=1 npm run walk` makes the server, database and browser believe it is that day, so the current month is full (needs the real build; port 3006 is used too). `WALK_CLIQ=0` leaves out the Cliq ask. Add `CORRECTION_MONTHLY_LIMIT=31` to seed many corrections.
- Viewing production safely: only inside `BEGIN READ ONLY … ROLLBACK`. The `?options=-c default_transaction_read_only=on` trick is ignored by the hosted connection pooler (checked 22 Dec 2026: `SHOW transaction_read_only` said `off`), so do not run the dev server against production. Never write to production from a branch.
- Tests sit beside the code as `*.test.ts`; cross-feature and portal tests are in `tests/`.
- Android kiosk unit tests, from `apps/android/`: `.\gradlew.bat :app:testDebugUnitTest`

## Change X, open Y

Each row lists the layers to check, in order: database, logic, HTTP route, screen, test.

| To change | Open |
| --- | --- |
| Punch rules (any order for kiosk 0.2.0 and later; IN then OUT and the 2-minute check-out guard for older kiosks and field punches) | `features/attendance/attendance.ts` (`anyOrder`), `platform/kiosk.ts`, `platform/api.ts`, `contracts/kiosk.md`, `tests/kiosk.test.ts` |
| A day's hours (first check-in to last check-out, corrections applied; a check-out punched before the first check-in is ignored) | `features/corrections/corrections.ts` (`effectiveDays`), `platform/kiosk.ts` (`firstInAt` for the kiosk), `features/reports/report.ts`, `apps/web/app/Home.tsx`, `apps/web/app/history/DayRow.tsx`, `features/corrections/corrections.test.ts`, `tests/kiosk.test.ts` |
| Automatic check-in (5 AM to noon IST, once a day per person) | `apps/android/app/src/main/java/com/elt/attendance/kiosk/PunchWindow.kt`, `apps/android/app/src/main/java/com/elt/attendance/kiosk/PunchSummary.kt` (`CheckedInToday`), `apps/android/app/src/main/java/com/elt/attendance/kiosk/KioskActivity.kt` (`autoPunch`) |
| Face matching and punch evidence | `features/biometrics/server.ts`, `features/biometrics/protocol.ts`, `apps/android/app/src/main/java/com/elt/attendance/kiosk/Capture.kt` |
| Face registration | `features/biometrics/self-service.ts`, `contracts/face-enrollment.md` |
| Kiosk screens and messages (the receipt pill and its wording) | `apps/android/app/src/main/java/com/elt/attendance/kiosk/KioskActivity.kt` (`showReceipt`), `apps/android/app/src/main/java/com/elt/attendance/kiosk/PunchSummary.kt`, `apps/android/app/src/main/java/com/elt/attendance/kiosk/KioskUi.kt` |
| Kiosk release and signing | `apps/android/app/build.gradle.kts`, `apps/android/README.md` |
| Sign-in, roles, companies | `features/access/access.ts`, `apps/web/app/AppShell.tsx` |
| AdminFlow login (who may sign in, role, email, password) | `features/adminflow/adapter.ts`, `features/adminflow/config.ts`, `apps/web/app/central/useCentralLogin.ts`, `apps/web/app/central/follow.ts` |
| Employee records, reporting manager, default manager | `features/access/migrations/011_default_manager.sql`, `features/access/employees.ts`, `features/access/profile.ts`, `features/access/http.ts`, `apps/web/app/admin/employee/page.tsx`, `apps/web/app/admin/TeamMembers.tsx` (Team: who reports to this person, add, and remove by naming the next manager), `features/access/employees.test.ts` |
| Home screen, sticky top bar (cropped logo `brand.barLogo`, HR Flow wordmark, first name and initials linking to Profile; no menu), bottom tabs Home · History · Leave · Regularize (`/corrections`) · Profile. HR and Admin get `AdminHome mine` as Home: their own day on top of every Admin tool | `apps/web/app/page.tsx`, `apps/web/app/Home.tsx`, `apps/web/app/admin/AdminHome.tsx`, `apps/web/app/brand.ts`, `apps/web/app/AppShell.tsx` (`me` in `useAuth()` is the one read of `/api/me/face-enrollment`), `apps/web/app/styles.css` |
| Profile tab (folded sections: details, this month, documents, face check-in help; photo upload; sign out). `/settings` redirects here | `apps/web/app/profile/page.tsx`, `apps/web/app/profile/profile.css`, `apps/web/app/admin/Fold.tsx`, `apps/web/app/settings/page.tsx` |
| Attendance history (the History tab shows the monthly report for oneself: `Report mine`, with the Zoho-migration news strip until `NOTICE.until` in Report.tsx; month summary with its incomplete days, day bars in one list or by week, day sheet with every punch) | `apps/web/app/history/page.tsx`, `apps/web/app/history/MonthDays.tsx`, `features/reports/day-shape.ts`, `tests/day-shape.test.ts`, `apps/web/app/report/Report.tsx`, `apps/web/app/history/DayRow.tsx` (day rows still used by Home, Records, Admin) |
| Leave rules (dates, halves, cancel, acting for someone, `?date=&type=&portion=&start=&end=` presets the form) | `features/leave/migrations/`, `apps/web/app/leave/autoType.ts`, `tests/leave-auto-type.test.ts`, `apps/web/app/PersonPicker.tsx`, `apps/web/app/api/leave/requests/[id]/cancel/route.ts`, `apps/web/app/api/leave/requests/[id]/override/route.ts`, `features/leave/leave.ts`, `features/leave/http.ts`, `apps/web/app/leave/LeavePortal.tsx`, `features/leave/PAYROLL-DECISIONS.md`, `features/leave/leave.test.ts`, `tests/portal-api.test.ts` (leave over HTTP) |
| Password reset (email link, and the Admin code) | `apps/web/app/ResetRequest.tsx`, `apps/web/app/reset-password/page.tsx`, `apps/web/app/reset-password/recovery.ts`, `features/access/reset.ts`, `features/access/migrations/010_assisted_reset.sql`, `features/live/migrations/004_reset.sql`, `features/access/reset.test.ts`, `tests/password-reset-api.test.ts`, `apps/web/recovery-helper.test.mjs` |
| Override of decided days (leave, corrections, work from home / field; `ChangeList` is shared with Leave and Corrections) | `apps/web/app/admin/Override.tsx`, `features/leave/leave.ts` (`overrideLeave`), `features/corrections/corrections.ts` (`overrideCorrectionDay`), `features/attendance/field.ts` (`overrideFieldDay`), `tests/override-api.test.ts` |
| Corrections (list scopes, History, the day's recorded times, filing for someone: `forEmployeeId`) | `features/corrections/corrections.ts`, `features/corrections/http.ts`, `apps/web/app/corrections/page.tsx`, `apps/web/app/PersonPicker.tsx`, `features/corrections/corrections.test.ts`, `tests/corrections.test.ts`, `tests/portal-api.test.ts` |
| Shifts, holidays, grace, one person's own start and end time | `features/schedule/migrations/`, `features/schedule/schedule.ts`, `features/schedule/manage.ts`, `features/schedule/http.ts`, `apps/web/app/admin/ShiftTimings.tsx`, `apps/web/app/admin/employee/page.tsx`, `features/schedule/schedule.test.ts`, `features/reports/report.test.ts`, `tests/portal-api.test.ts` |
| Monthly report and deductions (each month carries its correction trail: kiosk vs corrected times, reason, who decided; in the day sheet and both Excel downloads (formatted .xlsx written by `apps/web/app/report/xlsx.ts`: Summary / Days / Corrections sheets, or Team / Corrections); month stepper; whoever sees more than themselves gets everyone as a list first (payable days and the month as a strip: `monthMarks`, sent with `GET /api/reports/team`), and a name opens that person at `?employeeId=`; one person's month is the same `MonthDays` as History, with payable days up front and no fix buttons; counting rules folded) | `features/reports/report.ts`, `features/reports/day-shape.ts`, `features/reports/http.ts`, `apps/web/app/history/MonthDays.tsx`, `apps/web/app/report/page.tsx`, `apps/web/app/report/Report.tsx`, `apps/web/app/report/xlsx.ts`, `features/reports/report.test.ts` |
| Employee documents | `features/documents/documents.ts`, `features/documents/http.ts`, `apps/web/app/profile/Documents.tsx`, `apps/web/app/admin/DocumentsReview.tsx`, `features/documents/documents.test.ts` |
| Onboarding | `features/onboarding/onboarding.ts`, `features/onboarding/http.ts`, `apps/web/app/onboarding/page.tsx`, `apps/web/app/admin/OnboardingRow.tsx`, `apps/web/app/admin/PolicyEditor.tsx` |
| Work from home and field work (per-day modes: `portion` on each day; Admin applying for someone: `forEmployeeId` + `reason`) | `features/attendance/migrations/`, `features/attendance/field.ts`, `features/attendance/http.ts`, `apps/web/app/field/page.tsx`, `apps/web/app/field/TodayCard.tsx`, `apps/web/app/field/FieldCard.tsx`, `apps/web/app/field/DayPicker.tsx`, `apps/web/app/field/requests.tsx`, `apps/web/app/field/marks.tsx`, `apps/web/app/history/DayRow.tsx`, `apps/web/app/field/usePunch.ts`, `apps/web/app/admin/FieldQueue.tsx`, `apps/web/app/admin/FieldSettings.tsx`, `apps/web/app/admin/FieldPunches.tsx`, `apps/mobile/android/app/src/main/java/com/elt/attendance/portal/EltLocationPlugin.java`, `features/attendance/field.test.ts`, `tests/portal-api.test.ts` |
| Reporting manager role, their own team | `features/access/access.ts`, `features/access/team.ts`, `features/access/employees.ts`, `apps/web/app/admin/AdminHome.tsx`, `apps/web/app/admin/TeamMembers.tsx`, `apps/web/app/admin/employee/page.tsx`, `apps/web/app/profile/useTeam.ts`, `apps/web/app/team/page.tsx` (sends old links Home), `features/access/access.test.ts`, `features/access/employees.test.ts`, `features/notifications/notifications.test.ts` |
| Push notifications (words, who gets them, sending, signing a phone up, icon) | `features/notifications/text.ts`, `features/notifications/migrations/`, `features/notifications/notifications.ts`, `features/notifications/push.ts`, `features/notifications/http.ts`, `apps/web/app/push.ts`, `apps/web/app/api/pushSoon.ts`, `apps/web/app/api/internal/push/route.ts`, `apps/mobile/android/app/src/main/AndroidManifest.xml`, `scripts/schedule-push.sql`, `features/notifications/notifications.test.ts` |
| Cliq status and connecting to it | `features/cliq/README.md`, `features/cliq/cliq.ts`, `features/cliq/http.ts`, `features/cliq/migrations/`, `features/cliq/cliq.test.ts`, `apps/web/app/CliqConnect.tsx`, `apps/web/app/cliq.css`, `apps/web/app/api/pushSoon.ts`, `apps/web/app/api/internal/push/route.ts` |
| WhatsApp messages | `platform/whatsapp.ts`, `scripts/schedule-whatsapp.sql`, `tests/whatsapp.test.ts` |
| Live screen updates | `features/live/migrations/`, `apps/web/app/AppShell.tsx`, `features/live/live.test.ts` |
| Admin home (Requests strip with a History button on every panel, Password panel, today's strip, Present split into Office / Work from home) | `apps/web/app/admin/AdminHome.tsx` (also served at `/admin` by `apps/web/app/admin/page.tsx`), `apps/web/app/admin/DepartmentPicker.tsx`, `apps/web/app/admin/RequestHistory.tsx`, `apps/web/app/admin/ResetQueue.tsx`, `apps/web/app/admin/digest.ts`, `apps/web/app/admin/PresentBreakdown.tsx`, `apps/web/app/field/marks.tsx`, `tests/digest.test.ts` |
| Attendance records (Admin: compact totals, then Days, Leave and Corrections folded, for one person and a month or a year to date: "Till date 2026" adds up each month report) | `apps/web/app/admin/Records.tsx`, `apps/web/app/history/DayRow.tsx`, `features/reports/http.ts`, `apps/web/app/admin/AdminHome.tsx` |
| API routing | `platform/api.ts` |
| Database schema | the feature's migrations folder, then `scripts/migrate.ts` |
| Brand name, logo, colours, header wordmark ("HR Flow" and the "By <company>" line), browser tab title and icon (`apps/web/app/layout.tsx`), phone app name and ELT launcher icon / splash (`apps/mobile/android/app/build.gradle`, `apps/mobile/capacitor.config.ts`, `apps/mobile/android/app/src/elt/res/`) | `apps/web/app/brand.ts`, `apps/web/app/AppShell.tsx`, `apps/web/app/layout.tsx`, `apps/web/app/styles.css`, `apps/web/public/elt.png` |
| Trying a screen locally | `scripts/walk.ts` |
| Zoho People import (employees, punch history export) | `scripts/zoho-discover.ts`, `scripts/zoho-export.ts`, `scripts/zoho-import.ts` |
| Deployment and secrets | `DEPLOYMENT.md` |

## Traps

- `apps/web/app/layout.tsx` imports `apps/web/app/styles.css` before `AppShell`: the other way round, any stylesheet the shell pulls in (such as the folded cards) loads first and loses to the shared rules on every page.
- Every punch has a `device_id`, phone ones too (a fixed id): a kiosk punch is one with no row in `attendance_field_punches`.
- **Opening fast:** `apps/web/app/AppShell.tsx` draws the app from the last confirmed account in `localStorage` (`apps/web/app/lastAccount.ts`, cleared on sign-out, never a kiosk code) while `/api/signup` checks again; it never grants anything, the server checks every request. The font is `next/font` in `apps/web/app/layout.tsx`, so a build needs internet.
- `access_reviews` runs once per person in every list: keep it plpgsql (`features/access/migrations/012_fast_reviews.sql`). Production is PostgreSQL 17, where nested `LANGUAGE sql` functions are planned again on every call (58 people: 58 ms, now 8); the test database is newer and hides this.
- The On Duty canvas (`apps/web/app/DutyStreams.tsx`) draws its slow parts into a cached layer and letters from an atlas; drawing it all every frame kept phones 70 to 100% busy.

- Empty sections are not shown at all (no heading, no "Nothing here" line); when only past items exist, just the History link stays. Screens someone opens on purpose (History, an Admin request tile, Override) still say they are empty.
- HR Flow 1.0 (3 Dec 2026) has no location code or permission, so work from home check-in cannot work in it; 1.1 adds both. 1.1 is signed with a new key (`apps/mobile/README.md`), so 1.0 must be uninstalled first.
- Kiosk 0.1.3 was installed with a debug key. A phone still on it accepts 0.2.0 only when the APK carries the key rotation (`apps/android/README.md`, Build). Never uninstall the kiosk app to get past a signature error: that deletes its registered device key.
- Kiosk order rules follow the `X-Kiosk-Punch-Order` header, so deploy the server before the kiosk app and keep the old rule while any 0.1.3 kiosk is in use.
- `attendance.eltcorporate.com` has no DNS record yet; the phone app is built for `atttendance-wine.vercel.app` until it does.

Each of these has cost time. Add a line when something new does; delete a line once a test or check catches it.

- An HTTP module passes body fields by name. A new field left out there is dropped without an error; cover it in `tests/portal-api.test.ts`.
- `npm run dev` reads the root `.env.local`, which may name the hosted database. Use `npm run walk` to try screens.
- Open the local portal as `localhost`, not `127.0.0.1`, or the page stays on "Loading…".
- A new table must also go in the row-security list in `scripts/migrate.ts`.
- Do not `SELECT … FOR UPDATE` a signed-in employee's `access_employees` row: sign-in holds it `FOR SHARE`, so two requests can deadlock. Use an advisory lock.
- A test that backdates a punch can cross into yesterday just after midnight IST; query both days.
- `npm run dev` on the hosted database does not apply migrations. Code that selects a new column breaks those screens until the owner runs `npm run migrate`; `npm run walk` migrates its own database. Ship the migration before the code.
- Read a person's shift start and hours only through `scheduleDays` / `teamToday` in `features/schedule/schedule.ts`. Their own timings (`schedule_employee_timings`) are applied there; selecting `schedule_shifts.start_time` directly, or hardcoding 9:30, ignores them.
- On the hosted database, `.env.local` needs `SUPABASE_SECRET_KEY` or every list that signs profile photos (`/api/profile/directory`, `/api/employees-admin`) answers `storage_unavailable` (503). The Admin home and the person page (`apps/web/app/admin/employee/page.tsx`) open without the directory; the People list does not.
- `tests/portal.test.mjs` fails now and then with "other side closed" (about 3 runs in 5 on a Windows machine, with or without your change). Run `npm run test:portal` again before suspecting your code.
- The base `.cal*`, `.wfh-sum` and day-chip rules live in `apps/web/app/field/field.css`; the work from home tile look is in `apps/web/app/styles.css` under `:is(.leave-form,.field-apply)`. `GET /api/field/days?employeeId=` (Admin) is the calendar for applying on someone's behalf and reaches 210 days back.
- A work from home credit balance can be a half (2.5): never format it as a whole number or compare it with `.length` of days. Use `unitsOf` / `unitsText` in `apps/web/app/field/requests.tsx`.
- Zoho People API: ids are 17 digits (parse them as strings), refusals can be HTTP 200 with `{"error"}`, regularization silently ignores `sdate`/`edate`, and `getAttendanceEntries` refuses a former employee's `empId` or email ("Invalid User") but accepts their record id as `erecno`. `dateFormat` also formats the answer: a date-only one strips punch times and makes some days 500, so leave it off `getAttendanceEntries`.
- Assisted reset: a deactivated person cannot sign in, so issue answers 409 `account_deactivated`. The 15-minute code lifetime in `features/access/reset.ts` is an assumption: match it to the Supabase Auth email OTP expiry. It needs `SUPABASE_SECRET_KEY`; set `RESET_HASH_SALT` (otherwise the secret key salts the IP and identifier hashes).
- The leave panel's own History toggle (`LeavePortal`) is hidden inside the Admin panel (`.panel .leave-tools` in `apps/web/app/styles.css`): the panel's History button replaces it.
- A Next page file may export only what Next expects. A component shared with another page (e.g. `Report`, used by `/report` and `/history`) lives in its own file.
- The global `button:hover` in `apps/web/app/styles.css` turns every button orange; icon and chip buttons need their own `@media(hover:hover)` hover. `all:unset` on a button also removes borders.
- `cap sync` lists plugins from `apps/mobile/package.json`, not the root one: a new Capacitor plugin goes in both. The app must not call `PushNotifications.register()` without a google-services file in the build; the page waits for `push: true` from `/api/notifications`.
- Leave, corrections and work from home requests reach only the reporting manager, so an Admin's queue can be empty while people have requests waiting. Attendance records and the report still show an Admin everything, and "On leave" on Admin Home comes from `teamToday` (`onLeave`), not from the leave list.
- An Admin cannot approve their own requests (403 `self_decision_forbidden`, also for `forEmployeeId` = self). To seed an Admin's own data on walk, make another person their reporting manager and approve as that person; approving a manager's correction needs `overrideReason`.
- The Browser pane refuses 192.168.x addresses: test there on `localhost`, phones use the Wi-Fi address.
- `apps/web/app/report/xlsx.ts` writes the .xlsx by hand (stored zip). After changing it, open a sample with a spreadsheet reader (Python `openpyxl` works) before trusting it.
- `next build` (Turbopack) fails inside a git worktree that borrows `node_modules` through a junction ("Could not find the Next.js package"). Check with `npx next build apps/web --webpack`, or run `npm ci` in the worktree.

## Rules that must not break

- Kiosk 0.2.0 and later may punch IN or OUT in any order. For older kiosks and field punches, IN then OUT is required, the order resets each IST day, and a check-out within 120 s of check-in is refused on the database clock.
- Hours run from the day's first check-in to its last check-out; breaks are not removed.
- A punch face match needs at least 0.50 and a 0.10 lead over the runner-up. Registration calls a face a duplicate at 0.65. Server and kiosk values change together.
- Punch times are the server's. The kiosk shows success only after reading a committed receipt.
- Each employee has one encrypted face template. Only an HR reset retires it. Registration never creates a punch.
- HR and Admin see and change only their own company.
- An override moves its leave day out of its batch (`batch_id` null), so the other days keep their own decision; a paid day beyond the month's credit is still refused. Requests the employee cancelled stay cancelled: apply for them instead.
- One leave per date, except a first half plus a second half. Short leave shares a day with nothing (`assertFree` in `features/leave/leave.ts`). The report merges two halves of a day (`MIXED_LEAVE` when one is paid and one unpaid).
- Leave can be applied from the 1st of last month; an Admin or reporting manager applying for someone (never for themselves) is approved on creation, needs a reason and is logged; balances still apply.
- Original punches are never edited; corrections sit on top, including those an Admin or reporting manager files for someone (approved at creation, decided by them, reason recorded). Suspicious field punches are flagged, not deleted.
- Employees never see late grace.
- Words on screen: a day under the half-day hours is a "Half day" (never "half absent"), there is no "short day", and putting times right is "Regularize / regularization / regularized" (never fix or correct). Names in code, routes and tables keep "correction". History, its form (`/corrections`) and the tab follow this; the Admin panels, Profile, notifications and Excel files still say correction.
- A late day stays late. A short leave moves the late cut-off only when it covers the shift start and was applied before that day's check-in, or an Admin filed it for the person; an employee cannot apply one that starts before their check-in. Its hours still add to worked time.
- Late, worked hours (full day, half day), the Admin dashboard's "Expected" time and short-leave limits are measured from each person's own timings when an Admin has set them (start to end; a half day is half of that), otherwise from their shift. Late is after start plus the shift's grace. Weekly off and holidays always come from the shift. Own timings are dated and never deleted, so a change does not rewrite earlier months.
- Only an ADMIN adds work from home / field work credits, against a management approval; deciding a request never changes credits. A punch from the phone needs an approved request for that day. A half day (first or second half) uses half a credit and is still one request per date; one application may mix modes (credits are summed per day), and an Admin acting for someone (`forEmployeeId` + `reason`) creates it APPROVED. Requests list pending first; decided ones sit behind History (as in every Admin request list). Markers show only on approved days. Today's open day (checked in, not out) shows hours so far, not a dash.
- Taking HR Flow away in AdminFlow switches off the sign-in link, not the employee, so the kiosk keeps working. With AdminFlow on, `platform/api.ts` refuses admin, sign-in email and password changes (`managed_in_adminflow`). HR still approves sign-ups: AdminFlow takes new employees over from there.
- An applied migration is never edited (`scripts/migrate.ts` checks checksums); add a new file.
- A reset code from the Admin is shown once and never stored or logged; the Admin screen keeps it in component state only, never in `cached()` or localStorage.
- Every Admin request list keeps decided items behind History.
- Never log credentials or biometric data. Keep the template encryption key.
- Colours: blue (`--lv-paid`) is paid and short leave everywhere, grey unpaid leave, green worked, pink missing; orange is for things to tap.
- Office is the default work mode and is never marked. Work from home / field icons and their key show only on days approved for it.
- Team reports and their Excel include only active people of the reader's own company.

## Design rules

- Tokens only (`--ink --muted --paper --surface --line --orange --orange-soft --hover --danger-ink`, the `--wfh-*` colours), DM Sans. No gradients, glow or coloured left stripes; taps at least 44 px.
- Slim screens, no repeated text. Sections fold closed by default with `Fold` (`apps/web/app/admin/Fold.tsx`; `icon` adds a tile, folds with the same `group` close each other); neighbouring folds join into one rounded group. Accordions and the day line are rounded (14 px); data tables and the totals strip are square.
- Choices use the `.segmented` bar; lists use thin divider rows; day rows use the one-line `slim` row. Admin Home links (People, Records, Report) are three small one-line tiles in a row, full names read out; strip labels stay one short word (`short` in `REQ`). What opens under those strips is just as slim (the `.digest` rules in `apps/web/app/styles.css`).
- Motion: pages glide in, the tab pill slides, sheets (`.sheet`) slide up, and the Cliq screen shows one working day on a loop; the owner approved each. Animate only `transform` and `opacity`, and no ViewTransition around a page: it freezes the screen while the pill slides. Every animation stops under `prefers-reduced-motion`.

## Features

### features/access

Employees, sign-up, companies, roles, site assignments, profiles.
`access.ts` · `employees.ts` · `profile.ts` · `reset.ts` (Admin-assisted password reset) · `http.ts` · `provision.ts`

### features/adminflow

AdminFlow's connection (access, role, email, password, session) and the switch that hands sign-in to it. Off until both addresses are set.
`config.ts` · `adapter.ts` · `details.ts` · `http.ts` · `kit/connector.ts` · `kit/contract.ts` · `kit/signature.ts` (the kit is copied from the AdminFlow repo). Tests: `tests/adminflow-api.test.ts`, `tests/central-login.test.ts`

### features/attendance

The authoritative punch transaction, receipts, and work from home / field work (credits, approval, punches).
`attendance.ts` · `field.ts` · `http.ts` · `run-tests.mjs`. Credit and request tables: `migrations/004_wfh.sql`, `migrations/005_wfh_batches.sql` and `migrations/006_wfh_half_day.sql` (half days).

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

Paid, unpaid, half-day, short (to the minute, up to 2 h) and optional-holiday leave.
`leave.ts` · `http.ts` · `provision-work-date.ts`. Cancelled requests: `migrations/006_cancelled.sql`

### features/live

Data-free Realtime signals so open screens reload. SQL only: `migrations/`.

### features/cliq

A person's Zoho Cliq connection and the status each kiosk punch sets.

`cliq.ts` · `http.ts`

### features/notifications

Push messages to people's phones about requests. Rows are written by triggers in `migrations/`.
`text.ts` · `notifications.ts` · `http.ts` · `push.ts`

### features/onboarding

Per-employee onboarding checklist and policy acceptance.
`onboarding.ts` · `http.ts`

### features/reports

Monthly attendance report card and payable days. Days before `joined_on` are `NOT_JOINED`: never absent, and payable days count from the joining date. A full month is always 30 payable days (`PAY_DAYS`), not the calendar length.
`report.ts` · `day-shape.ts` · `http.ts`

### features/schedule

Shifts, assignments, holiday calendars, late grace, and each person's own start and end time (`migrations/006_employee_timings.sql`). Unassigned employees get the General Shift.
`schedule.ts` · `manage.ts` · `http.ts` · `import-calendar.ts` · `provision-assignment.ts`

## Shared code

### platform

`api.ts` · `kiosk.ts` · `auth.ts` · `http.ts` · `db.ts` · `storage.ts` · `supabase-admin.ts` · `whatsapp.ts` · `whatsapp-http.ts` · `whatsapp-cli.ts`

### scripts

`migrate.ts` · `test-features.ts` · `check-codemap.mjs` · `dev-web.mjs` · `dev-db.mjs` · `walk.ts` · `zoho-discover.ts` · `zoho-export.ts` · `zoho-import.ts` · `schedule-whatsapp.sql` · `schedule-push.sql`

## Apps

### apps/web

Next.js employee and admin portal. `next.config.mjs`

### apps/web/app

- Shell: `layout.tsx` · `page.tsx` · `AppShell.tsx` · `Home.tsx` · `push.ts` · `lastAccount.ts` · `brand.ts` · `dates.ts`
- Parts: `Avatar.tsx` · `DutyStreams.tsx` · `MonthBar.tsx` · `MyRequests.tsx` · `PasswordField.tsx` · `PersonPicker.tsx` · `PullHint.tsx` · `PullToRefresh.tsx` · `ResetRequest.tsx` · `SecondFactor.tsx` · `Toast.tsx`
- Pages: `corrections/page.tsx` · `history/page.tsx` · `history/DayRow.tsx` · `history/MonthDays.tsx` · `leave/page.tsx` · `leave/LeavePortal.tsx` · `leave/autoType.ts` · `profile/page.tsx` · `profile/Documents.tsx` · `report/page.tsx` · `report/Report.tsx` · `report/xlsx.ts` · `schedule/page.tsx` · `schedule/SchedulePortal.tsx` · `settings/page.tsx`
- Team: `team/page.tsx` · `profile/useTeam.ts`
- Field and onboarding: `field/page.tsx` · `field/FieldCard.tsx` · `field/TodayCard.tsx` · `field/marks.tsx` · `field/DayPicker.tsx` · `field/requests.tsx` · `field/usePunch.ts` · `onboarding/page.tsx` · `onboarding/OnboardingProgress.tsx`
- Password reset: `reset-password/page.tsx` · `reset-password/recovery.ts`
- Admin: `admin/page.tsx` · `admin/AdminHome.tsx` · `admin/employee/page.tsx` · `admin/digest.ts` · `admin/people-types.ts` · `admin/Birthdays.tsx` · `admin/DepartmentPicker.tsx` · `admin/DocumentsReview.tsx` · `admin/Cards.tsx` · `admin/ExpiringDocs.tsx` · `admin/FieldQueue.tsx` · `admin/FixQueue.tsx` · `admin/RequestHistory.tsx` · `admin/ResetQueue.tsx` · `admin/Records.tsx` · `admin/FieldPunches.tsx` · `admin/FieldSettings.tsx` · `admin/OnboardingRow.tsx` · `admin/PeopleList.tsx` · `admin/TeamMembers.tsx` · `admin/PolicyEditor.tsx` · `admin/Fold.tsx` · `admin/Override.tsx` · `admin/PresentBreakdown.tsx` · `admin/ShiftTimings.tsx`
- API: `api/[...path]/route.ts` · `api/internal/whatsapp/route.ts` · `api/internal/push/route.ts` · `api/pushSoon.ts` · `api/leave/balance/route.ts` · `api/leave/requests/route.ts` · `api/leave/requests/[id]/decision/route.ts` · `api/leave/requests/[id]/cancel/route.ts` · `api/leave/requests/[id]/override/route.ts` · `api/leave/requests/[id]/attachment/route.ts` · `api/leave/requests/[id]/attachment/confirm/route.ts`
AdminFlow login: `central/useCentralLogin.ts` · `central/follow.ts` · `central/domain.ts` · `central/ssoClient.ts` (copied from the AdminFlow repo)

### apps/android/app/src/main/java/com/elt/attendance/kiosk

The Android kiosk.

- Screens: `KioskActivity.kt` · `KioskUi.kt`
- Camera and face: `Capture.kt` · `FaceEngine.kt`
- Punch: `PunchWindow.kt` · `PunchSummary.kt` · `PendingPunch.kt` · `Transport.kt`
- Setup and registration: `LocalDeviceSetup.kt` · `SetupPolicy.kt` · `EnrollmentPolicy.kt` · `EnrollmentRecovery.kt`
- Voice: `KioskVoicePlayer.kt` · `PunchVoice.kt` · `VoiceGuidance.kt`

### apps/android/tools

`generate-kiosk-voice.mjs` builds the Hindi voice clips.

### apps/mobile

Capacitor shell that loads the deployed portal. `capacitor.config.ts`

### apps/mobile/android/app/src/main/java/com/elt/attendance/portal

`MainActivity.java` · `EltLocationPlugin.java`
