<!-- PURPOSE: How a kiosk punch reaches Zoho Cliq, and what was not confirmed on a real Cliq account. -->
# Cliq status

- Cliq lets a token change only its owner's status, so each person connects once: `POST /api/cliq/connect` → Zoho's Accept page → `GET /api/cliq/callback`. The Zoho account's email must equal the HR Flow email.
- The refresh token is stored with AES-256-GCM (`CLIQ_TOKEN_KEY_HEX`), bound to the employee. `cliq_links` keeps its row after disconnecting, so the full-screen ask never returns; Profile offers to connect again.
- There is no queue: a pass compares each person's latest kiosk punch with `sent_punch_id`. It runs after a kiosk punch is answered and every minute with the push job (`/api/internal/push`).
- One call, `PUT /api/v2/statuses/ephemeral`: IN = available "Present" until midnight IST, OUT = away "Checked out" for 7 days or until the next check-in. Phone punches (work from home, field) send nothing.
- To confirm in the first trial: `expiry` is an absolute time in milliseconds (Zoho's example suggests it), 7 days is accepted, and `/oauth/user/info` returns `Email` for the scope `AaaServer.profile.READ`.
