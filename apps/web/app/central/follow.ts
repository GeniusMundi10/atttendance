// PURPOSE: Make the sign-in on this website equal to AdminFlow's answer: start it, keep it, or end it. No browser code here, so it is tested alone.
import type { createSsoClient } from './ssoClient.ts'

/** `signed_out` shows the sign-in page. `stopped` shows a message: no access, or AdminFlow cannot be asked. */
export type Step = { step: 'in' | 'signed_out' } | { step: 'stopped', title: string, message: string }

export type Deps = {
  sso: Pick<ReturnType<typeof createSsoClient>, 'check' | 'start'>
  /** The Supabase user signed in on this website, if any. */
  user(): Promise<string | undefined>
  begin(accessToken: string, refreshToken: string): Promise<void>
  end(): Promise<void>
  /** Which employee AdminFlow last signed in here, and as which Supabase user. AdminFlow knows people by employee, the session by user. */
  known: { read(): string | null, write(value: string | null): void }
}

export const pair = (employeeId: string, userId: string) => employeeId + ':' + userId
const FAILED = 'HR Flow could not sign you in'

export async function follow({ sso, user, begin, end, known }: Deps): Promise<Step> {
  const here = await user()
  let answer: Awaited<ReturnType<Deps['sso']['check']>> | Awaited<ReturnType<Deps['sso']['start']>> = await sso.check()
  if (answer.outcome === 'allowed') {
    if (here && known.read() === pair(answer.localId, here)) return { step: 'in' }
    answer = await sso.start()
  }
  switch (answer.outcome) {
    case 'started': {
      // Whoever was signed in here before must not leave anything behind for the next person.
      if (here) await end()
      await begin(answer.accessToken, answer.refreshToken)
      const now = await user()
      if (!now) return { step: 'stopped', title: FAILED, message: 'This browser did not keep the login. Allow this website to store data, then try again.' }
      known.write(pair(answer.localId, now))
      return { step: 'in' }
    }
    // This says nothing about the person: whoever is in stays in, and the server still checks every request.
    case 'unavailable':
      return here ? { step: 'in' } : { step: 'stopped', title: FAILED, message: answer.message }
    case 'denied':
      if (here) await end()
      known.write(null)
      return { step: 'stopped', title: 'You cannot use HR Flow right now', message: answer.message }
    default:
      if (here) await end()
      known.write(null)
      return { step: 'signed_out' }
  }
}
