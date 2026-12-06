'use client'
// PURPOSE: Admin home list of birthdays in the current IST week (Mon-Sun); day and month only, never a year.
import { Icon } from '../AppShell'
import { Avatar } from '../Avatar'
import type { DirectoryEntry } from '../../../../features/access/profile.ts'
import '../profile/profile.css'

const weekday = new Intl.DateTimeFormat('en-IN', { weekday: 'long', timeZone: 'UTC' })
const istToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date())

export function Birthdays({ people }: { people: DirectoryEntry[] }) {
  const today = istToday()
  const start = new Date(today + 'T12:00:00Z')
  start.setUTCDate(start.getUTCDate() - ((start.getUTCDay() + 6) % 7))
  const rows = Array.from({ length: 7 }, (_, i) => {
    const day = new Date(start.getTime() + i * 86400000)
    const key = day.toISOString().slice(5, 10)
    return people.filter(p => p.birthday === key).map(p => ({ p, day, isToday: day.toISOString().slice(0, 10) === today }))
  }).flat()
  if (!rows.length) return null
  return <div className="card birthdays">
    <h2>Birthdays this week</h2>
    <ul className="action-list">{rows.map(({ p, day, isToday }) => <li key={p.employeeId} className={isToday ? 'today' : undefined}>
      <Avatar name={p.displayName} photoUrl={p.photoUrl} />
      <div><strong>{p.displayName}</strong><span className="muted">{weekday.format(day)}</span></div>
      {isToday && <Icon name="cake" size={20} />}
    </li>)}</ul>
  </div>
}
