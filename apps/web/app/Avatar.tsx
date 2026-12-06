// PURPOSE: A person's photo in a circle, or their initials tile when there is no photo; also the client-safe department labels.
import type { Department } from '../../../features/access/profile.ts'

// Client copy of DEPARTMENT_LABELS (profile.ts pulls in server-only modules); the Record type fails typecheck if the codes drift.
export const DEPARTMENT_LABELS: Record<Department, string> = {
  SALES: 'Sales', MARKETING: 'Marketing', OPERATIONS: 'Operations', HR: 'HR', ADMIN: 'Admin',
  ACCOUNTS: 'Accounts', TECH: 'Tech', FOUNDERS_OFFICE: 'Founders Office',
}
const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0]!.toUpperCase()).join('')

export function Avatar({ name, photoUrl, size = 36 }: { name: string, photoUrl?: string | null, size?: number }) {
  const box = { width: size, height: size }
  return photoUrl
    ? <img className="avatar-photo" src={photoUrl} alt="" style={box} />
    : <span className="tile avatar" aria-hidden="true" style={{ ...box, fontSize: Math.round(size / 3) }}>{initials(name)}</span>
}
