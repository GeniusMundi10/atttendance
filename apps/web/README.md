<!-- PURPOSE: Configure and verify password recovery for the employee portal. -->
# Employee web portal

## Screens (`app/`)

- `AppShell.tsx` owns the one Supabase session (password sign-in and sign-up sending `company: brand.company`, approval wait, sign-out with a notice for a wrong-company account, admin authenticator), the shared outline `Icon` set, the top bar and the five-tab bar. `brand.ts` picks name, logo and theme colour from `NEXT_PUBLIC_BRAND` (`<html data-brand>`, tokens in `styles.css`).
- `central/` signs in through AdminFlow when it is switched on (`features/adminflow/README.md`): `follow.ts` decides, `useCentralLogin.ts` runs it on opening, every minute and on return.
- Home (`Home.tsx`): Today card with a device-time clock and, while checked in, the `DutyStreams.tsx` canvas; face registration steps with the six-digit code; recent days. It exports the `clock`, `dayLabel` and `duration` formatters.
- `history/DayRow.tsx` is the one attendance-day row (full, or `slim` for Admin) shared by Home, History and Admin.
- `leave/LeavePortal.tsx` uses a leave-type dropdown, shows a batch as one card and exports `LeaveRequests`, reused by Admin.
- `settings` uploads the photo (canvas to 400 px JPEG, signed PUT, confirm) and birth date, and holds Biometric issues.
- `profile` shows this month's attendance, leave and corrections used; `profile/Documents.tsx` is the per-person document list, also used on the employee page.
- `PullToRefresh.tsx` wraps the page content: pulling down runs the reloads screens register with `useOnRefresh` (touch only).
- `Avatar.tsx` is the photo-or-initials circle and holds the client copy of the department labels.
- `field`: apply against credits, decide the team's requests, and on an approved day the check-in card. `field` and Home's `FieldCard`: location from `window.Capacitor.Plugins.EltLocation`, else browser geolocation, which the server flags `BROWSER_LOCATION` because it cannot detect fake GPS. The next action comes from today's punches of any source.
- `onboarding` and Home's `OnboardingProgress` card ("N of 6 done", hidden when off or complete).

## Admin (`app/admin/`)

- Admin home is a requests strip (leave, corrections, face, account, onboarding) and a today strip (not in, late, on time, on leave from `digest.ts`) that fold open in place, plus `Birthdays` (this IST week) and `ExpiringDocs`.
- People and access: `PeopleList` (search, status and department filters), Late grace, `PolicyEditor`, `DocumentsReview` and folded Admin access.
- `employee/page.tsx` is one person: details, status, onboarding start and stop, documents, face reset (`&reset=1` opens it), history.
- Attendance records has employee search and `FieldPunches` (link to the work from home / field work requests, and flag review).
- `polish.css` holds the motion (behind `prefers-reduced-motion`) and the amber dot for requests waiting over 2 days; `LeaveRequests` uses the same `rq` card markup as the other requests.

`tests/digest.test.ts` checks the digest rules (each person's shift start and grace, holidays and weekly offs left out, leave): `npm run test:portal`.

# Employee password reset

Employees select **Forgot password?** on the portal sign-in screen and enter their work email. The link opens in a browser, including when requested from the Android employee app. Submitting matching passwords redeems the link. An employee with an enrolled authenticator may also be prompted for a code.

## Supabase Auth configuration

Configure staging and production separately. Deploy the reset page before enabling its email template.

1. Configure a custom SMTP sender for employee mailboxes. Disable click tracking on recovery emails so the link fragment reaches the browser intact.
2. In Auth URL Configuration, allow the portal's exact reset URL. For production this is `https://attendance.eltcorporate.com/reset-password`. Use the staging portal's corresponding URL in the staging project.
3. In the **Reset Password** email template, set the link to:

   ```html
   <a href="{{ .RedirectTo }}#token_hash={{ .TokenHash }}&amp;type=recovery">Reset your password</a>
   ```

## Verification

From the repository root, run `npm --prefix apps/web run test:password-reset`, then `npm run typecheck`, `npm run build`, and `npm run test:portal`.

Before rollout, exercise staging with dedicated test accounts:

- Request a link from desktop sign-in. Open it, close the page without submitting, then reopen the original email link and complete the reset. Check that the old password fails, the new password works, and reopening the used link offers a fresh request after submission.
- Request a link from the Android employee app, open it from the mailbox in the external browser, and sign in to the app with the new password.
- Open a link while the browser is signed in as a different test employee. Confirm only the mailbox owner's password changed and the existing portal session still belongs to the other employee.
- Check that a pending employee still sees the approval screen and that an MFA-enrolled administrator completes the authenticator challenge.

Record pass/fail results without including passwords, recovery links, or authenticator codes.
