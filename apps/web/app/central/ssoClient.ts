// PURPOSE: Ask AdminFlow who is logged in, log someone in with their AdminFlow password, and log them out. Exact copy from the AdminFlow repo (sso-client/src/client.ts): change it there.

/** `unavailable` means AdminFlow could not be asked. It says nothing about the person, so nobody is thrown out for it. */
type NotIn = { outcome: 'logged_out' } | { outcome: 'denied' | 'unavailable'; message: string };
export type CheckResult = { outcome: 'allowed'; localId: string } | NotIn;
export type LogInResult = { outcome: 'logged_in' } | { outcome: 'refused' | 'unavailable'; message: string };
export type StartResult = { outcome: 'started'; localId: string; accessToken: string; refreshToken: string } | NotIn;

const UNAVAILABLE = 'AdminFlow is not answering. Check your internet connection and try again.';

/** `apiUrl` is the central API, for example https://adminflow-api.eltcorporate.com */
export function createSsoClient({ apiUrl }: { apiUrl: string }) {
  async function send(path: 'login' | 'session' | 'check' | 'logout', input: object = {}): Promise<{ status: number; body: Record<string, string>; message: string }> {
    try {
      // The browser adds AdminFlow's own cookie. This website never sees it. JSON makes the browser ask permission first.
      const response = await fetch(`${apiUrl}/v1/sso/${path}`, { method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' }, body: JSON.stringify(input), cache: 'no-store', signal: AbortSignal.timeout(15_000) });
      const body = await response.json();
      return { status: response.status, body, message: body.error?.message ?? UNAVAILABLE };
    } catch {
      return { status: 0, body: {}, message: UNAVAILABLE };
    }
  }

  async function ask(path: 'session' | 'check'): Promise<{ body: Record<string, string> } | NotIn> {
    const { status, body, message } = await send(path);
    if (status === 200) return { body };
    if (status === 401) return { outcome: 'logged_out' };
    return { outcome: status === 403 ? 'denied' : 'unavailable', message };
  }

  return {
    /** Checks the AdminFlow email and password. Afterwards `check` and `start` work. Keep the password nowhere. */
    async logIn(email: string, password: string): Promise<LogInResult> {
      const { status, message } = await send('login', { email, password });
      if (status === 200) return { outcome: 'logged_in' };
      return { outcome: status >= 400 && status < 500 ? 'refused' : 'unavailable', message };
    },

    /** Asked when the website opens, every minute, and when someone comes back to the tab. */
    async check(): Promise<CheckResult> {
      const answer = await ask('check');
      return 'body' in answer ? { outcome: 'allowed', localId: answer.body.localId! } : answer;
    },

    /** The application's own login for this person. Hand it to the application's login library and keep it nowhere else. */
    async start(): Promise<StartResult> {
      const answer = await ask('session');
      if (!('body' in answer)) return answer;
      const { localId, accessToken, refreshToken } = answer.body as { localId: string; accessToken: string; refreshToken: string };
      return { outcome: 'started', localId, accessToken, refreshToken };
    },

    /** Logs out of AdminFlow, and with it of every application. False when AdminFlow did not answer, so they are still logged in. */
    async logOut(): Promise<boolean> {
      const { status } = await send('logout');
      return status === 200 || status === 401;
    },
  };
}
