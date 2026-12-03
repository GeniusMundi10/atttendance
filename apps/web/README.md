<!-- PURPOSE: Configure and verify password recovery for the employee portal. -->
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
