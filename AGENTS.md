# ELT Attendance

Read `CODEMAP.md` first, then the contract for your task:

- Punches, receipts, kiosk requests: `contracts/kiosk.md`
- Face registration and HR reset: `contracts/face-enrollment.md`
- Profile, documents, onboarding, field attendance, grace, live updates: `contracts/people.md`
- Web portal code: also `apps/web/AGENTS.md`

Keep UI, server validation and tests close to the feature that owns them. Use a short PURPOSE comment in hand-written source files. Never print credentials or biometric data.

Run `npm run check` before finishing; for kiosk changes also run `.\gradlew.bat :app:testDebugUnitTest` from `apps/android`. Say which external checks (real camera, device, Supabase, WhatsApp) were not run. Add new source files to `CODEMAP.md`.

Before finishing, keep the map true: update the "Change X" row you used, add a line under Traps for anything that surprised you (or a test instead, if one can catch it), and delete what is no longer so.
