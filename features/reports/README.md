<!-- PURPOSE: Explain the monthly attendance report card rules, routes and checks. -->
# Monthly attendance report

`report.ts` builds one employee's month from the schedule (`features/schedule`), effective days (punches plus approved
corrections, `features/corrections`) and approved leave (`features/leave`). It stores nothing.

Rules (Attendance & Leave Policy and HR Flow, with ELT's decisions of 7 Dec 2026):

- Full day 9 h, half day 4.5 h (General Shift, `schedule/migrations/005_policy_day.sql`).
- 4.5 h or more is present; under 9 h is also a short-hours day. Under 4.5 h is a half day (0.5 absent).
- One punch only is a missed punch and counts absent until a correction is approved; no punch is absent.
- Late is check-in after shift start + the shift's grace (10 min). Short leave always adds to worked time, but never covers a late arrival after the fact: it moves the late cut-off only if it starts at or before shift start (older requests with no start time do too) and was applied before that day's check-in (`leave_requests.created_at` earlier than the effective check-in). Only whoever may act for the person (an Admin, or their reporting manager) can excuse a late afterwards, by applying the short leave for them with a reason (`byAdmin`: the request and its override decision were written together).
- Late and short-hours days each have three free occasions a month; each one after that is 0.25 day absent (separate counters).
- Full unpaid leave is 1 absent day; half-day leave covers half and the other half needs 4.5 h of work.
- Holidays and weekly offs are never absent. Payable days = 30 − total absent days for every full month, whatever its length (weekly offs and holidays paid); from a mid-month joining date, the days left in the month (at most 30).

Routes: `GET /api/reports/month?employeeId=&month=YYYY-MM` (self, manager or HR/Admin; also every punch as recorded, for the day sheet) and
`GET /api/reports/team?month=YYYY-MM` (totals for everyone the caller may read). The portal page is `/report`, with
Excel (CSV) downloads for one person and for everyone.

Test: `node --experimental-strip-types --test features/reports/report.test.ts` (rules without a database; the query test
needs `REPORTS_TEST_DATABASE_URL`, which `npm run test:features` supplies).

`/report` is linked from Profile and Admin.
