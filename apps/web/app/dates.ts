// PURPOSE: The portal's one way to show dates and times: "Tue, 15 Dec" (year only when not this year) and "10:17 pm".
const IST = 'Asia/Kolkata'
const thisYear = () => new Intl.DateTimeFormat('en-CA', { timeZone: IST, year: 'numeric' }).format(new Date())
const short = new Intl.DateTimeFormat('en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' })
const withYear = new Intl.DateTimeFormat('en-IN', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
const clock = new Intl.DateTimeFormat('en-IN', { hour: 'numeric', minute: '2-digit', timeZone: IST })

/** A calendar day ("YYYY-MM-DD", or an ISO timestamp's date part) as "Tue, 15 Dec", adding the year when it isn't this year. */
export function dayText(date: string): string {
  const day = date.slice(0, 10)
  const at = new Date(day + 'T12:00:00Z')
  return (day.slice(0, 4) === thisYear() ? short : withYear).format(at)
}

/** A moment as Indian time of day: "10:17 pm". */
export const timeText = (iso: string) => clock.format(new Date(iso))

/** Minutes as "2 h 20 min", "2 h" or "20 min". */
export const minutesText = (minutes: number) => [Math.floor(minutes / 60) && Math.floor(minutes / 60) + ' h', minutes % 60 && minutes % 60 + ' min'].filter(Boolean).join(' ') || '0 min'

/** "Mon, 14 Dec – Fri, 18 Dec", or one day when both ends match. */
export const dayRange = (from: string, to: string) => from === to ? dayText(from) : `${dayText(from)} – ${dayText(to)}`
