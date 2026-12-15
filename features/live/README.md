# Live updates (database half)

`migrations/001_live.sql` creates schema `elt_live` and, after commit of each row change, sends a data-free `{kind}` broadcast through `realtime.send` to topic `ops:<company of the employee>` (joinable only by that company's active HR/Admin; `002_company.sql`) and to `user:<auth uid>` for each active subject link of the row's employee. Contract: `contracts/people.md` section 9.

- Triggers: punch, leave, correction, signup, face, document, onboarding tables (see the migration).
- `elt_live.can_join(topic, uid)` backs the `elt_live_join` policy on `realtime.messages`.
- Without a `realtime` schema (plain PostgreSQL) signals are a no-op; the policy is created only where `realtime.messages`, `auth.uid()` and role `authenticated` exist. A failed signal never fails the write.

Test: `npm run test:features` (`live.test.ts`, stubbed `realtime.send`). Not covered locally: the real Realtime policy and delivery to a browser; check on the hosted project after migrating.

Browser half: `apps/web/app/AppShell.tsx` joins the channels, and `useLive(kinds, reload)` reloads only the sections that read that kind (throttled; Admin attendance at most every 15 s).
