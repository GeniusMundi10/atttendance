<!-- PURPOSE: What ELT Attendance deploys where, in which order, with which settings, and how to check a release. -->
# ELT Attendance deployment plan

## What runs where

| Piece | Code | Deploy to | Why |
|---|---|---|---|
| Sign-in (accounts, passwords, admin authenticator) | Supabase Auth | Supabase project `odfxtvdptvptbntndqsv` | Issues the tokens the server verifies. |
| Database | `features/*/migrations` | Postgres of the same Supabase project | One managed, backed-up Postgres close to the server. |
| Portal + API | `apps/web`, `platform/`, `features/` | Next.js on Vercel, Node 22 functions in Mumbai, HTTPS on `attendance.eltcorporate.com` | Keeps API requests close to Supabase and reuses the existing signed kiosk routes. |
| WhatsApp sender | `POST /api/internal/whatsapp` | Supabase Cron invokes a Vercel function every minute | Each call processes a bounded batch of committed punches. |
| Kiosk app | `apps/android` (`com.elt.attendance.kiosk`) | The mounted Android phone | Its registered hardware key signs kiosk requests. |
| Employee app | `apps/mobile` (`com.elt.attendance.portal`, Capacitor shell; Growbro flavor `com.growbro.attendance.portal`) | Google Play internal/closed track, or a signed APK shared with staff | It loads the live portal, so screen changes ship with the server; the app only changes when its URL or icon does. |

Not deployed: ngrok, the local embedded Postgres, `KIOSK_INTEGRITY_DEV_BYPASS`, and debug APKs. They were for the local trial only.

## Server settings

Set these in the Vercel project settings. Scope Preview and Production separately. Preview uses a dedicated staging Supabase project, test employee accounts, staging encryption keys, and Meta test recipients. Keep production secrets out of preview builds. Never commit or print them.

| Variable | Value |
|---|---|
| `DATABASE_URL` | Privileged PostgreSQL runtime connection from the environment's Supabase Connect dialog. Use the Supavisor transaction pooler for serverless traffic. For the migration operator use the direct connection or session pooler. |
| `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | New project URL and publishable key. Needed at **build** time too. |
| `SUPABASE_SECRET_KEY` | Server-only secret key of the same Supabase project, used by `platform/storage.ts` for the private `profile-photos` (2 MB, JPEG/PNG) and `employee-documents` (5 MB, PDF/JPEG/PNG) buckets. Never a `NEXT_PUBLIC_` variable. |
| `CORRECTION_MONTHLY_LIMIT` | Optional. Attendance regularizations each employee may have pending or approved per month (0–31). Defaults to 3, the policy value. |
| `KIOSK_TEMPLATE_KEY_HEX` | 32-byte hex key that encrypts face templates. **Back it up**; losing it makes every registered face unreadable. |
| `KIOSK_ENROLLMENT_CODE_KEY_HEX` | Separate 32-byte hex key for enrollment-code digests. |
| `KIOSK_FACE_ENROLLMENT_NOTICE_VERSION`, `KIOSK_FACE_ENROLLMENT_NOTICE_TEXT` | ELT-approved biometric notice; registration is unavailable without it. |
| `KIOSK_SKIP_PLAY_INTEGRITY` | Set to `1` for the current kiosk build. Registered device signatures and face validation remain required. |
| `KIOSK_REQUIRE_FACE_RECHECK` | Set to `1` to refuse old kiosk builds (punch evidence v1) with `426 KIOSK_UPDATE_REQUIRED`. Leave unset until every kiosk runs APK 0.1.2. Rollout: install APK 0.1.2 on every kiosk, confirm punches succeed, then set it to `1` and redeploy. |
| `WHATSAPP_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_TEMPLATE`, `WHATSAPP_TEMPLATE_LANGUAGE` | WhatsApp Cloud API; template body takes `{{1}}` first name, `{{2}}` checked in/out, `{{3}}` IST time. |
| `WHATSAPP_CRON_SECRET` | A random secret per environment. Store the same value in that environment's Supabase Vault as `elt_whatsapp_cron_secret`. |
| `NEXT_PUBLIC_ADMINFLOW_API_URL`, `NEXT_PUBLIC_ADMINFLOW_URL` | ELT project only, and only at the switch-on below: `https://adminflow-api.eltcorporate.com` and `https://adminflow.eltcorporate.com`. Needed at **build** time. Unset means HR Flow keeps its own sign-in. |
| `NODE_ENV=production` | Supplied by the Next.js production build/runtime. Leave the kiosk integrity dev bypass unset on all hosted environments. |

## Cliq status

The app never asks anyone to connect until all three secrets exist.

1. Run `npm run migrate` before the deploy (adds `cliq/001_cliq.sql`).
2. In the [Zoho API console](https://api-console.zoho.in) add a **Server-based Application** and the redirect address `https://<portal domain>/api/cliq/callback`, one for each portal domain.
3. Set `CLIQ_CLIENT_ID`, `CLIQ_CLIENT_SECRET` and `CLIQ_TOKEN_KEY_HEX` (a new 32-byte hex key: `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`) as server secrets, then redeploy. Losing the key means everyone connects again.
4. Outside Zoho India also set `CLIQ_ACCOUNTS_URL` and `CLIQ_API_URL` (for example `https://accounts.zoho.com` and `https://cliq.zoho.com`).

Retries use the push schedule (`scripts/schedule-push.sql`). To pause, remove `CLIQ_CLIENT_ID` and redeploy.

## Phone notifications

Push to the Android app needs Firebase (free), set up once by someone with the company's Google account:

1. In the Firebase console create a project and add the Android app `com.elt.attendance.portal` (and `com.growbro.attendance.portal` for Growbro).
2. Put the downloaded `google-services.json` in `apps/mobile/android/app/`, raise `versionCode`, then build and release the app.
3. Project settings → Service accounts → Generate new private key. Set the whole JSON as the server variable `FCM_SERVICE_ACCOUNT` (secret; never in the repo). Do this only after step 2 is on people's phones: an older build without the plugin ignores it, a build made with the plugin but without `google-services.json` crashes when it signs up.
4. Run `scripts/schedule-push.sql` once per environment. Messages go out right after each action; this schedule retries the ones that failed. It uses the same Vault secrets as the WhatsApp schedule. Pause with `SELECT cron.unschedule('elt-push-notifications');`.

## Vercel project settings

Connect the repository through Vercel's Git integration. Select **Next.js**, set the **Root Directory** to `apps/web`, enable **Include source files outside of the Root Directory in the Build Step**, and select **Node.js 22.x**. The lockfile and shared server modules live at the repository root. Use the checked-in install and build commands and the default Next.js output directory. Set the production branch explicitly. Feature branches receive previews.

Use a stable staging branch URL in Supabase Vault so a new preview deployment on that branch receives subsequent calls. Keep WhatsApp Cloud API tokens, Play service account JSON, database credentials and encryption keys in server-only variables. The Android signing key and ElevenLabs key are unnecessary for the hosted application.

## Fresh Supabase switch on the existing Vercel project

Keep the Vercel project and `https://atttendance-wine.vercel.app` domain. The private, gitignored `.env.vercel.production.local` in the workspace contains the six replacement Production values: `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, `DATABASE_URL` (new project's transaction pooler, port 6543), `KIOSK_TEMPLATE_KEY_HEX`, `KIOSK_ENROLLMENT_CODE_KEY_HEX`, and `KIOSK_SKIP_PLAY_INTEGRITY=1`. Copy those values into the existing Vercel project's Production environment variables and redeploy a commit that includes the kiosk integrity setting. Do not upload or commit the private file. Keep the existing approved notice variables; face registration is unavailable if they are missing.

The new project has the versioned app migrations and a fresh active site. Auth users, employee records, kiosks, attendance and face registrations start empty. Existing users sign up again against the new Auth project; approve the first admin with `features/access/provision.ts` using the new project's connection. Register each phone's existing device ID and public key in the new database for the new site. On a phone with an unresolved enrollment attempt, tap **Check registration status**, then generate a new code. Recreate the Supabase Cron/Vault schedule if WhatsApp delivery is needed.

## Supabase Auth settings (dashboard, project `odfxtvdptvptbntndqsv`)

1. Authentication → Sign In / Providers → Email: enabled, **password sign-in on**. Either keep **Confirm email off**, or turn it on only after adding a custom SMTP sender (Authentication → SMTP) — the built-in sender allows only a few emails per hour.
2. URL Configuration: Site URL `https://attendance.eltcorporate.com`; remove `localhost` and ngrok entries.
3. Multi-factor: TOTP enabled (required for HR accounts; optional for ADMIN accounts).
4. JWT signing: asymmetric keys (the server verifies tokens against the project JWKS).

## Release order

1. **Back up** the database and the two key variables.
2. **Migrate**: `npm ci && DATABASE_URL=… npm run migrate`. Migrations are versioned and checksummed; it also enables row security and removes Data API access on every attendance table.
3. **Deploy staging first.** Import the GitHub repository into Vercel using the Vercel project settings above. Push a staging branch, verify its preview build, and run the acceptance checks on its stable HTTPS hostname. Point the staging kiosk at a host it can reach with its existing device authentication. Vercel's interactive preview login blocks native kiosk requests; use a dedicated staging hostname with suitable deployment-protection settings. Keep production data isolated.
4. **Schedule WhatsApp in staging.** Enable Cron (`pg_cron`), `pg_net`, and Vault in the staging Supabase project. In Vault create `elt_attendance_origin` with the stable HTTPS origin and `elt_whatsapp_cron_secret` with the matching function secret. For a Vercel-protected endpoint also store its automation bypass token as `elt_vercel_protection_bypass`. Run [the schedule SQL](scripts/schedule-whatsapp.sql) as the scheduler administrator. The named job is safe to reapply. Stop any standalone sender for this environment. Check Vercel function status and outbox progress as well as the cron log: an HTTP request queued by Cron can still fail at its destination.
5. **Kiosk app**: build the release bundle with the ELT upload key (`ELT_UPLOAD_*` variables, see `apps/android/README.md`) and install it on the phone. The current build does not request Play Integrity tokens.
6. **Register each kiosk**: on first launch enter `https://atttendance-wine.vercel.app` and an admin PIN; then on the server run
   `node --experimental-strip-types features/biometrics/provision.ts register DEVICE_ID SITE_ID PUBLIC_KEY` with the ID and key the kiosk shows.
7. **Employee app**: `ELT_PORTAL_URL=https://attendance.eltcorporate.com npm run mobile:sync`, then build a signed release in `apps/mobile/android` and publish it.
8. **First admin**: sign up in the app, then on the server
   `ACCESS_DATABASE_URL=… node --experimental-strip-types features/access/provision.ts approve-signup EMAIL` and `… operator-role EMPLOYEE_UUID ADMIN`. Everyone after that is approved from the app's **Admin** tab; an ADMIN can promote another approved account in **Admin access**.
9. **Sites and people**: create sites with `features/access/provision.ts site …`; staff sign up in the app and an admin approves them (approval assigns the first active site — see the note below). Add WhatsApp numbers with `provision.ts whatsapp EMPLOYEE_UUID +91…`.

## Production promotion

The sender attempts up to 20 due rows per invocation, admits new work for 20 seconds, and gives a Cloud API request five seconds. Failed sends become eligible after one minute. Monitor the count and age of unpublished rows and the endpoint's `published` and `deferred` counts. Sustained intake above the scheduled throughput requires adjusting capacity.

Require the GitHub `Attendance checks` pull-request check on your production branch. After staging passes, back up production, apply the versioned migrations using the production migration connection, then merge the tested commit to the Vercel production branch. Run migrations once from a trusted operator shell with `DATABASE_URL` in its environment; Vercel builds and previews do not run them. Point the existing attendance domain at the verified production deployment, configure the production schedule, then repeat the acceptance checks. A kiosk already registered to that domain and database retains its identity.

To pause notification delivery, run `SELECT cron.unschedule('elt-whatsapp-outbox');` in the affected Supabase project. Pending rows stay in the database. Reapply the schedule SQL to resume. To roll back application code, promote the previous compatible Vercel deployment. Keep additive database migrations in place.

## Release check (about 15 minutes)

- `https://attendance.eltcorporate.com` shows the sign-in screen; `/api/employees` without a token returns 401.
- A new account shows **Pending approval**; Admin → New accounts → Approve gives it an `ELT000xx` ID.
- Home → **Get my code** → enter it on the kiosk → face captured → Home shows **Face registered**.
- Look at the kiosk between 5 AM and noon: it checks in by itself and shows a dark box with the name and **Checked in**; Home shows **Checked in at …** within 5 seconds; a WhatsApp message arrives if a number is set.
- A second person trying to register an already-registered face sees **"Hey <name>, you are already registered"**.
- Pull the kiosk's network, punch, restore it: the punch syncs automatically.
- Submit simultaneous punches on staging and retry the same signed request after a dropped response. Verify one receipt per original request and record cold and warm latency and database connection counts.
- Check in, then check out twice: each check-out is accepted and shows the hours since the first check-in. (Kiosks before 0.2.0 refuse a check-out within two minutes and a second check-out.) Listen to the Hindi prompts on the mounted kiosk.
- Verify the WhatsApp endpoint rejects a POST with no bearer secret. Exercise a delivery outage with staging credentials, confirm the punch commits, then restore delivery and verify the queue drains. A provider acceptance followed by a database commit failure can result in a duplicate notification.

## AdminFlow login

What it does: [features/adminflow](features/adminflow/README.md). In this order:

1. Back up the database, run `npm run migrate` and deploy, as in the release order. Nothing changes for anyone yet.
2. In AdminFlow, connect HR Flow at `https://hrflow.eltcorporate.com/api/adminflow` and test the connection.
3. Compare people and roles in AdminFlow with HR Flow (Admins above all), then let AdminFlow send access and share passwords (the phone app needs them). A shared password replaces the HR Flow one as soon as that person has chosen their own in AdminFlow; until then the old one works.
4. Set both `NEXT_PUBLIC_ADMINFLOW_*` variables on the ELT Vercel project and redeploy. Check one Employee and one Admin on the website and in the phone app.
5. To go back, remove the two variables and redeploy. Roles stay as AdminFlow last set them.

Never set these variables on the Growbro project.

## Before real employees use it

- Run the physical acceptance in `README.md` on the mounted kiosk (lighting, photo/screen spoof attempts, latency) and calibrate the match thresholds; the duplicate-face check uses the same 0.50 score as a punch.
- Get the WhatsApp message template approved by Meta.
- New sign-ups are assigned to the first active site by name. Add a site picker to the approval step before a second site goes live.
- The automatic check-in window, 5 AM to noon (check-out is always a tap) is one company-wide setting in `apps/android/.../PunchWindow.kt`.
- The full `npm run check` passed, including feature, integration, portal checks and the production build. Run it again for each release candidate; Vercel, Supabase, Play Console, Meta configuration, and hosted acceptance still require the operator steps above.

## Growbro.ai

Growbro is a second company on the same backend, database, Supabase project and kiosk APK. Its portal is a second Vercel project built from the same repository. Build-time brand is set by `NEXT_PUBLIC_BRAND=growbro` (see `apps/web/app/brand.ts`).

1. **Vercel project**: import the same repository again. Root Directory `apps/web`, and the same settings as the ELT project (see "Vercel project settings"). Copy the same server and public Supabase variables as ELT, plus `NEXT_PUBLIC_BRAND=growbro`. Do not add a second set of WhatsApp or encryption keys: the same values must be used so that the database and kiosk keep working.
2. **Domain**: give it its own domain, `attendance.growbro.ai` (add it to the Growbro Vercel project and point its DNS there). Use the same HTTPS settings as ELT.
3. **Supabase Auth**: keep Site URL `https://attendance.eltcorporate.com` and add `https://attendance.growbro.ai/**` to the URL Configuration redirect list. Sign-in emails and the WhatsApp template are shared across companies, so keep their wording company-neutral.
4. **Migrations**: run `npm run migrate` once against the shared database (already covered by the ELT release order if it has run). Do not run it again per company.
5. **Choose Growbro's site**:
   - Same office as ELT: `node --experimental-strip-types features/access/provision.ts company-site GROWBRO EXISTING_SITE_UUID`. The same kiosk device then serves both companies.
   - Own office: `provision.ts site UUID NAME` for the new site, then register its kiosk with `node --experimental-strip-types features/biometrics/provision.ts register DEVICE_ID SITE_ID PUBLIC_KEY`, using the same APK.
6. **First Growbro ADMIN**: the first person signs up in the Growbro app, then an operator on the server runs `approve-signup EMAIL` and `operator-role EMPLOYEE_UUID ADMIN` (`features/access/provision.ts`). Later ADMIN grants are made in the portal.
7. **Employee app**: Android application ID `com.growbro.attendance.portal`. Build it with `BRAND=growbro ELT_PORTAL_URL=https://attendance.growbro.ai npm run mobile:sync`, then `gradlew assembleGrowbroRelease`. Use a separate Growbro keystore and back it up apart from the ELT keys (see `apps/mobile/README.md`).
8. **Kiosk**: unchanged. It still shows "ELT Attendance" in its header and the ELT notice wording. Plan that change separately if it matters to Growbro staff.
9. **Shared behaviour to know about**: the WhatsApp cron posts to one origin (`elt_attendance_origin`) and drains one shared outbox, so do not add a second schedule for Growbro. A shared kiosk greets a registered face of either company by first name; face matching is site-wide, not per company.
