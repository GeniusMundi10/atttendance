<!-- PURPOSE: Document the attendance transaction boundary and its PostgreSQL test command. -->
# Attendance transaction

Apply `migrations/001_punches.sql` to the application database. Call `findCommittedPunchRetry` inside the shared transaction before checking or consuming a challenge. It locks the request ID until commit. For a new request, verify evidence, check employee and site eligibility, consume the challenge, then call `recordPunch` in that same transaction. Commit before returning its receipt to the kiosk.

`recordPunch` serializes requests for each employee, requires IN then OUT within each IST day (unless the caller passes `anyOrder`, as kiosk 0.2.0 and later do), and inserts the receipt, audit and outbox row together. The returned `recordedAt` is the database clock instant. Only the owning HTTP layer authorizes `getPunchReceipt` and `listPunchReceipts` callers.

Test command (with `pg` and `embedded-postgres` installed):

```sh
node features/attendance/run-tests.mjs
```

The command creates a disposable database; the suite creates and removes its own schema with synthetic identities. To use an existing dedicated test database instead, set `ATTENDANCE_TEST_DATABASE_URL` and run `node --experimental-strip-types --experimental-test-isolation=none --test features/attendance/attendance.test.ts`.

## Work from home and field work

Apply `migrations/003_field.sql`, `004_wfh.sql` and `005_wfh_batches.sql`. An ADMIN switches WFH or field work on per person and allocates day credits against the management approval; the employee applies for one or more days (today included); the reporting manager approves day by day (`access_reviews`, the same rule as leave), and Admins change decided days through Override; only an approved day allows a check-in from the employee app. `field.ts` records it through the same `recordPunch` (device `FIELD_DEVICE_ID`, site = first active assignment). Suspicious evidence is flagged, never refused: `STALE_FIX`, `LOW_ACCURACY`, `IMPOSSIBLE_JUMP`, `REPEATED_FIX`, `BROWSER_LOCATION`; `mock: true` is refused (`422 mock_location`). On an approved day the employee's Home shows the one work from home card (`apps/web/app/field/TodayCard.tsx`). `GET /api/field/marks` tells lists which people are on an approved day so attendance rows and names can carry a house icon or `WFH` / `FIELD` tag. Rules and routes: `contracts/people.md` §6. `http.ts` exports `fieldApi` for `/api/field/`. Test: `npm run test:features` (`field.test.ts`; coordinates are synthetic, nothing is logged).

## Punch rules

- False check-out guard: an OUT within `MIN_SECONDS_BEFORE_OUT` (120 s, measured on the database clock) of the IN is refused as `ATTENDANCE_OUT_TOO_SOON` with `lastRecordedAt` and `waitSeconds`; the kiosk says when check-out will be allowed.
- The IN/OUT order resets each IST day, so a forgotten check-out stays that day's missed punch and the next day starts with IN. `FieldCard`'s next action follows the same rule.
- `ATTENDANCE_ACTION_ORDER` also returns `lastRecordedAt`, which the kiosk turns into plain text.
