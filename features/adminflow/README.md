# AdminFlow login

AdminFlow is ELT's central login. It decides which ELT people may sign in to HR Flow, their role (Employee, HR or Admin), their sign-in email and their password. It can also replace the name, Employee ID, WhatsApp number, joining date, department, job title and photo (`details.ts`), once an Admin has switched that on in AdminFlow. HR Flow keeps everything else: attendance, leave, sites, managers, face registration and whether someone is employed.

## The two halves

- **Connector** (`http.ts`, `adapter.ts`, `kit/`): AdminFlow calls `/api/adminflow/health` (which also lists the roles), `/access`, `/session` and `/people` (who can sign in with which role, read when an Admin presses Sync now there). The routes are open to the internet, so every request must carry AdminFlow's signature, is valid for five minutes and works once (`adminflow_used_requests`). The connector works as soon as it is deployed and its migration has run.
- **Website** (`apps/web/app/central/`): on when both `NEXT_PUBLIC_ADMINFLOW_API_URL` and `NEXT_PUBLIC_ADMINFLOW_URL` are set at build time (`config.ts`). Until then the sign-in page and the Admin screens are unchanged.

## What a request does

| AdminFlow sends | HR Flow does |
| --- | --- |
| A role | Finds the employee by ID, or by email the first time. Switches the sign-in link on and sets the role, email and (when sent) password hash |
| A role for someone unknown | Creates the employee like an approved sign-up: next Employee ID, the company's default site. HR still approves the face |
| No role | Switches off the link and the operator role, bans the login and ends its sessions. The employee stays active, so **the kiosk keeps working**; deactivating is HR's decision |

Employee details: an empty value changes nothing, and a department HR Flow does not have is left out. AdminFlow's work phone number becomes the WhatsApp number, so **punch alerts go to it**; a number without a country code is Indian. The joining date decides the pay days and the wait for optional holidays. A number or date HR's own form would refuse is left out too. What HR types here is replaced the next time AdminFlow sends that person. Two people may swap Employee IDs. An ID held by someone who does not sign in here is refused, for HR to sort out. New employees skip IDs that are taken (`access/migrations/013_skip_used_codes.sql`).

**New employees start here.** They create an account, HR approves it, and the next **Sync now** in AdminFlow lists them for an AdminFlow admin to add. AdminFlow takes their name, email, Employee ID, WhatsApp number (as their mobile number), joining date, department and job title, nothing else. For people it already has, it takes the number only where it has none.

It refuses, with a sentence the AdminFlow admin reads: removing the last Admin, a person HR deactivated, someone of another company, an email already in use, and a new person whose name matches an employee without a login. Changes appear in the person's history as AdminFlow (`actor_employee_id` is empty).

## Once the website half is on

- The website signs in through AdminFlow on AdminFlow's own domain. The phone app, and any address outside that domain, keep the password form and check the password against Supabase; AdminFlow shares a person's password only after they have chosen their own.
- HR Flow refuses admin changes, sign-in email changes and password resets with `managed_in_adminflow` (`platform/api.ts`), and its screens hide them.
- HR accounts still confirm with their authenticator; Admins do not, as before.
- If AdminFlow does not answer, people already signed in stay in.

## Growbro.ai

AdminFlow holds ELT's people only (`COMPANY`). Never set the two addresses on the Growbro Vercel project: it keeps its own sign-in.

Tests: `tests/adminflow-api.test.ts` (connector, on PostgreSQL) and `tests/central-login.test.ts` (website). Switch-on steps: [deployment guide](../../DEPLOYMENT.md#adminflow-login).

`kit/` and `apps/web/app/central/ssoClient.ts` are copies from the AdminFlow repo; change them there.
