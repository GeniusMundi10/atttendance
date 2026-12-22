// PURPOSE: Remember the last confirmed account on this phone, so the app opens at once while the server checks again.
// It only decides what is drawn first: every request is still checked by the server, and a changed answer replaces it.
import type { Account, Me } from './AppShell'

type Last = { userId: string, account: Account, me: Me | null }
const KEY = 'hrflow-last'

export function readLast(userId: string | undefined): Last | null {
  try {
    const last = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Last | null
    return last && userId && last.userId === userId && last.account?.state === 'approved' ? last : null
  } catch { return null }
}
/** A kiosk code request is never written to browser storage (contracts/face-enrollment.md); it is dropped here for every caller. */
export function writeLast(last: Last | null) {
  try {
    if (last) localStorage.setItem(KEY, JSON.stringify({ ...last, me: last.me && { ...last.me, activeCodeRequest: null } }))
    else localStorage.removeItem(KEY)
  } catch { /* private mode: the app just checks first */ }
}
