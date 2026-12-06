<!-- PURPOSE: Document the attendance transaction boundary and its PostgreSQL test command. -->
# Attendance transaction

Apply `migrations/001_punches.sql` to the application database. Call `findCommittedPunchRetry` inside the shared transaction before checking or consuming a challenge. It locks the request ID until commit. For a new request, verify evidence, check employee and site eligibility, consume the challenge, then call `recordPunch` in that same transaction. Commit before returning its receipt to the kiosk.

`recordPunch` serializes requests for each employee, requires IN then OUT, and inserts the receipt, audit and outbox row together. The returned `recordedAt` is the database clock instant. Only the owning HTTP layer authorizes `getPunchReceipt` and `listPunchReceipts` callers.

Test command (with `pg` and `embedded-postgres` installed):

```sh
node features/attendance/run-tests.mjs
```

The command creates a disposable database; the suite creates and removes its own schema with synthetic identities. To use an existing dedicated test database instead, set `ATTENDANCE_TEST_DATABASE_URL` and run `node --experimental-strip-types --experimental-test-isolation=none --test features/attendance/attendance.test.ts`.

## Field attendance

Apply `migrations/003_field.sql` (`attendance_field_grants`, `attendance_field_punches`). `field.ts` records a named employee's punch from the employee app through the same `recordPunch` (device `FIELD_DEVICE_ID`, site = first active assignment) and needs an unrevoked admin grant covering today (IST). Suspicious evidence is flagged, never refused: `STALE_FIX`, `LOW_ACCURACY`, `IMPOSSIBLE_JUMP`, `REPEATED_FIX`; `mock: true` is refused (`422 mock_location`). `http.ts` exports `fieldApi` for `/api/field/`. Test: `npm run test:features` (`field.test.ts`; coordinates are synthetic, nothing is logged).
