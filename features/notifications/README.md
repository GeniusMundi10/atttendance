# Push notifications

Database triggers (`migrations/001_notifications.sql`) write one row per person and request whenever leave, a correction or a work from home / field request is asked for, approved, rejected, changed or overridden, whichever code path did it.

- A new request goes to whoever `access_reviews` names: the reporting manager, else the company's default manager, else that company's HR and Admins. The answer goes to the employee.
- Cancelling approved leave tells the same reviewer (`migrations/002_leave_cancelled.sql`); cancelling a pending request only withdraws its message.
- Changing or deactivating a reporting manager moves the messages of everything still waiting to the new reviewer.
- A failing trigger only logs a warning; it never blocks the request.
- Sending: `push.ts` sends waiting rows through Firebase Cloud Messaging, right after the action (`apps/web/app/api/pushSoon.ts`), and every minute for retries through `POST /api/internal/push` (`scripts/schedule-push.sql`). Rows older than a day are not sent. There is no list inside the app.
- Push stays off, and the app never asks for permission, until `FCM_SERVICE_ACCOUNT` is set. Setup: `DEPLOYMENT.md`, "Phone notifications".

Test: `features/notifications/notifications.test.ts` (own database; the Firebase request is checked against a stand-in). Not covered: real Firebase delivery to a phone.
