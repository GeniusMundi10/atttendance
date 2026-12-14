<!-- PURPOSE: Operator notes for the employee documents feature. -->
# Documents

Server for employee documents (`contracts/people.md` section 4). Files live in the private `employee-documents` bucket at `<employeeId>/<documentId>`; paths are made by the server only.

- Tables: `document_types`, `employee_documents`, `document_audit` (`migrations/001_documents.sql`). Enable RLS on all three; only the server connects.
- Flow: `POST uploads` makes an `UPLOADING` row and a signed upload URL; the browser PUTs the file; `POST :id/confirm` checks size and magic bytes, then marks it `PENDING`. A bad file is deleted and the row stays `UPLOADING`.
- A `replaceNote` sent with the upload is kept in that row's `reason` until confirm, which moves it to the replaced row. Replacing a `VERIFIED` document without a note fails with `400 note_required` at upload and again at confirm.
- Employees cannot upload `hr_only` types (offer and appointment letters) but can list and view their own.
- Operator views of someone else's file write a `VIEW` audit row before the 60 s link is issued.
- Test: `npm run test:features` (needs `DOCUMENTS_TEST_DATABASE_URL`, set automatically). Storage is stubbed; real Supabase Storage, bucket creation and a browser PUT are not covered.

- The required set is Aadhaar, PAN, bank passbook and address proof. Operators upload, review, verify and reject.
- A database trigger refuses leaving `VERIFIED` without a reason.
- `requiredDocumentsStatus` is the no-auth read for onboarding. `http.ts` exports `documentsApi` (`/api/documents/`).
