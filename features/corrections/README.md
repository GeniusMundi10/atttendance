<!-- PURPOSE: Describe the correction workflow and feature-owned PostgreSQL test. -->
# Attendance corrections

Employees submit one or more IST work dates with proposed IN, OUT, or both and a reason. A date remains reserved while pending or approved. Each employee may hold `CORRECTION_MONTHLY_LIMIT` (default three) distinct dates in each IST calendar month; `GET /api/corrections/requests` returns the limit. Rejection releases the date. Only the employee's reporting manager (or the company default, see `access_reviews`) sees and decides each date; HR and admins do so only when there is no such manager, and give an override reason. Each decision checks the displayed revision. An ADMIN (their company) or the reporting manager (their own people; `actsFor`) can also file for someone (approved at once, no monthly limit, reason required) and override any date at any time (`POST days/:id/override`: approve, reject or change the times, with a reason; logged in the person's change history), never their own. `GET day?date=&employeeId=` returns the times on record for one day, which the form fills in. Original kiosk punches remain immutable; approved values appear in the effective day view with correction provenance.

`listEffectiveDays` gives each day's first check-in and last check-out, with approved corrections applied. A check-out punched before the day's first check-in is ignored, so that day still needs a check-out.

Run the feature suite with a dedicated PostgreSQL test database:

```sh
CORRECTIONS_TEST_DATABASE_URL=postgres://... node --experimental-strip-types --test features/corrections/corrections.test.ts
```

`npm run test:features` starts disposable PostgreSQL and supplies the test URL. The feature suite uses a temporary schema and synthetic identities.
