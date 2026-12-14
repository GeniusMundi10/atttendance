# Onboarding

Admin switches onboarding on per employee (`POST /api/onboarding/:employeeId/start`); only then does the employee see the six-step checklist (details, documents, photo, face, policy, complete). Admin writes the policy text (`POST policy`) and marks onboarding complete once steps 1-5 are done.

Steps are derived on read from `profileFacts`, `requiredDocumentsStatus` and `kiosk_face_registrations`; only policy acceptance and completion are stored (`001_onboarding.sql`, after access 001-004, biometrics 001-003 and documents 001).

Check: `npm run test:features` (the suite needs `ONBOARDING_TEST_DATABASE_URL`, set by `scripts/test-features.ts`). Routes: see `contracts/people.md` section 5.

`http.ts` exports `onboardingApi` for `/api/onboarding/`. The policy is per company (`migrations/002_company.sql`).
