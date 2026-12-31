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

/** Hours as people say them: "2 h", "45 min", "1 h 20 min". */
export function hoursText(hours: number): string {
  const total = Math.round(hours * 60), h = Math.floor(total / 60), m = total % 60
  return [h || !m ? `${h} h` : '', m ? `${m} min` : ''].filter(Boolean).join(' ')
}

const dayMonth = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' })
const noon = (date: string) => new Date(date + 'T12:00:00Z')
export const addDays = (date: string, n: number) => new Date(Date.parse(date) + n * 86400000).toISOString().slice(0, 10)
/** The Monday of a date's week. */
export const monday = (date: string) => addDays(date, -((noon(date).getUTCDay() + 6) % 7))
/** A week's heading: "This week", "24 Nov" or "24 to 30 Nov". */
export const weekTitle = (first: string, last: string, today: string) => monday(first) === monday(today) ? 'This week' : first === last ? dayMonth.format(noon(first))
  : `${first.slice(0, 7) === last.slice(0, 7) ? Number(first.slice(8)) : dayMonth.format(noon(first))} to ${dayMonth.format(noon(last))}`

/** The days of one request, without the year: "Tue, 5 Jan", "5 – 9 Jan", "8 – 12, 15 Jan". A Sunday in between does not break a run; any other missing day does. */
export function datesText(dates: string[]): string {
  const runs: [string, string][] = []
  for (const d of [...new Set(dates)].sort()) {
    const run = runs.at(-1), gap = run ? (Date.parse(d) - Date.parse(run[1])) / 86400000 : 0
    if (run && (gap === 1 || (gap === 2 && noon(addDays(d, -1)).getUTCDay() === 0))) run[1] = d
    else runs.push([d, d])
  }
  if (runs.length === 1 && runs[0]![0] === runs[0]![1]) return short.format(noon(runs[0]![0]))
  // The month is named once, after the last day that falls in it.
  const name = (d: string, next?: string) => next?.slice(0, 7) === d.slice(0, 7) ? String(Number(d.slice(8))) : dayMonth.format(noon(d))
  return runs.map(([a, b], i) => (a === b ? '' : name(a, b) + ' – ') + name(b, runs[i + 1]?.[0])).join(', ')
}

/** "Mon, 14 Dec – Fri, 18 Dec", or one day when both ends match. */
export const dayRange = (from: string, to: string) => from === to ? dayText(from) : `${dayText(from)} – ${dayText(to)}`
