<!-- PURPOSE: Explain bounded paid leave policy, scheduling prerequisite, and feature checks. -->
# Paid leave pilot

This first slice grants exactly one full paid day per employee per month, with no
carry forward. A pending request reserves the day; approval moves it to used;
rejection releases it. Dates must be strictly after today's Asia/Kolkata date and
within the same calendar month. The database holds a single balance row per
employee and month and serializes writes with `FOR UPDATE`.

Leave validates dates against the employee's effective shift through
`features/schedule/schedule.ts`: weekly offs and public holidays are rejected,
while restricted holidays remain work dates for optional-holiday handling. An
accepted date is copied to `leave_work_dates` to preserve the existing foreign
key. Employees without an effective shift assignment must be assigned one
before applying. For legacy onboarding only, an operator can still register
explicit dates with `LEAVE_PROVISION_DATABASE_URL` and
`node --experimental-strip-types features/leave/provision-work-date.ts EMPLOYEE_UUID YYYY-MM-DD`.
Use a restricted database account for provisioning. This slice does not prorate
for joining date or calculate payroll pay.

Requests are `PAID` or `UNPAID` (`migrations/002_leave_type.sql`). Unpaid leave
uses the same date window, schedule check and approval flow but never touches
the balance; it is recorded only, with no salary effect. Every request needs a
note (`note_required`), a date can hold only one open or approved request, except a first half plus a second half
(`date_already_requested`), and the latest decision reason is returned with each
request so employees see why a request was rejected.
`migrations/003_policy.sql` adds the rest of the policy: `portion` (FULL, FIRST_HALF, SECOND_HALF) for paid and
unpaid leave (a half paid day reserves 0.5), `SHORT` leave of 1 minute to 2 hours, one a day, with 8 hours a month (`short_leave_limit`),
and `OPTIONAL` holiday on a restricted holiday once a calendar year, from three months after `joined_on`
(`not_restricted_holiday`, `optional_holiday_not_yet`, `optional_holiday_used`). Unpaid leave is refused while any paid
leave is left this month (`paid_leave_available`). The balance also returns `shortHoursLeft`, `optionalHolidayLeft` and
`optionalHolidayFrom`. `PAYROLL-DECISIONS.md` records how the open policy questions were settled; `features/reports`
applies them.

Only the reporting manager sees and decides a request (`access_reviews`: the set manager, else the
company's default manager, else that company's HR and Admins). Rejection requires a reason. A manager
who is also HR or Admin can change decided requests, with a reason (HR: verified `aal2` MFA). An ADMIN (anyone in their company) or the reporting manager (their own people; `actsFor`) can apply for someone, approved at once, and override any single day (`POST requests/:id/override`: approve, reject, switch paid / unpaid), with a reason. Nobody can decide their own request. Decision
history is append only. All roles, subject links, and report scope come from the
database; routes use the existing verified portal bearer token.

Apply `migrations/001_paid_leave.sql` after the access migration. The coordinator
migrator must include all `leave_*` tables in its RLS and grant restrictions.
Routes are `GET /api/leave/balance`, `GET|POST /api/leave/requests`,
`POST /api/leave/requests/:id/decision` and `POST /api/leave/requests/:id/cancel`. The portal is `/leave`.

Feature test command: `node --experimental-strip-types --test features/leave/leave.test.ts`
with `LEAVE_TEST_DATABASE_URL` set to a disposable PostgreSQL database. Tests
create and drop their own schema with synthetic identities.

## Range, short start, window and attachments (`migrations/004_leave_more.sql`)

Every leave type may be requested from tomorrow up to 60 days ahead (`date_out_of_window`); the paid balance belongs
to the work date's month. Unpaid leave may take `toDate` (up to 31 calendar days): one row per working day, sharing a
`batch_id`, each in its own month; offs and holidays are skipped, and every month touched needs its paid day used or
reserved first. Approving or rejecting any row decides the whole batch (same status). Short leave needs `shortStart`
(`HH:MM`) and must fit inside the day's shift (`short_outside_shift`). Once the person has checked in that day (an approved correction counts), their own short leave cannot start before the minute of that check-in (`409 short_before_check_in`): short leave never covers a late arrival. Whoever applies for them with `forEmployeeId` (an Admin, or their reporting manager) is not held to this. One optional PDF/JPEG/PNG (5 MB) attachment per
request or batch lives in the private `leave-attachments` bucket: `POST …/:id/attachment` (upload link),
`POST …/:id/attachment/confirm`, `GET …/:id/attachment` (60 s link). Only the owner may attach, only while pending.

## Picked days and cancelling (`migrations/006_cancelled.sql`)

`POST /api/leave/requests` takes `days: [{date, leaveType: PAID|UNPAID, portion}]` (1 to 31 distinct working days) in
place of `workDate`/`toDate`: one batch. Per month, paid days must fit the balance (`no_paid_day_available`), and unpaid
days need the month's paid leave used, reserved or picked in the same request (`paid_leave_available`).
The employee may cancel days of their own request (`{dates?}`, all by default): any day while it is `PENDING`, today and later once it is
`APPROVED` (`409 leave_already_taken` for the past). Cancelled days leave the batch when others stay. The status is read under a lock shared with decisions,
so exactly one of the two wins; the other gets `409 already_decided` or `409 request_cancelled`. The paid day is released,
and the reviewer is notified when approved leave is cancelled. A cancelled day with no punches is Absent in the report.

## Short leave column (`migrations/007_short_leave_minutes.sql`)

Came from an interim hotfix on `main`. It lets the column hold whole minutes, which short leave now uses: without it, anything but half-hour steps is refused by the database.
