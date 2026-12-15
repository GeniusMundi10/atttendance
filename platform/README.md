# Platform (shared server code)

- `api.ts` dispatches every API route to the features, including signed kiosk enrollment, status, cancel and complete calls, employee code issuance and status, HR reset and receipts. The web API route only delegates here.
- `kiosk.ts` composes the single punch transaction. `auth.ts` verifies the portal token, `http.ts` bounds input, `db.ts` owns the pool.
- `storage.ts` wraps private Supabase Storage: signed upload and download links; `confirmUpload` checks magic bytes and size and deletes bad objects. Paths are always made by the server. It needs the server-only `SUPABASE_SECRET_KEY`; `storage.test.ts` stubs `fetch`.
- `supabase-admin.ts` changes sign-in emails.
- `whatsapp.ts` drains due attendance outbox rows into WhatsApp Cloud API template messages. On Vercel, Supabase Cron calls `POST /api/internal/whatsapp` for a bounded pass (`scripts/schedule-whatsapp.sql`). `npm run whatsapp` runs the standalone sender.

Test: `npm run test:integration`.
