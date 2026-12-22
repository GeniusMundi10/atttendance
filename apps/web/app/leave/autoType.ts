// PURPOSE: Decide which picked leave days are paid and which are unpaid, so the employee only taps dates.
type Portion = 'FULL' | 'FIRST_HALF' | 'SECOND_HALF'
export type DayType = 'PAID' | 'UNPAID'
export const units = (p: Portion) => p === 'FULL' ? 1 : 0.5

/**
 * `picks` in the order they were tapped. Each month's paid leave (`paidLeft`, by YYYY-MM) goes to the days tapped first and the rest
 * are unpaid. If that strands half a paid day beside an unpaid full day (the server refuses that), full days are served first instead.
 */
export function autoTypes(picks: Record<string, Portion>, paidLeft: Record<string, number>): Record<string, DayType> {
  const out: Record<string, DayType> = {}
  for (const month of new Set(Object.keys(picks).map(d => d.slice(0, 7)))) {
    const dates = Object.keys(picks).filter(d => d.startsWith(month))
    const give = (order: string[]) => {
      let left = paidLeft[month] ?? 0
      for (const d of order) { const paid = units(picks[d]!) <= left; out[d] = paid ? 'PAID' : 'UNPAID'; if (paid) left -= units(picks[d]!) }
      return left
    }
    if (give(dates) > 0 && dates.some(d => out[d] === 'UNPAID')) give([...dates].sort((a, b) => units(picks[b]!) - units(picks[a]!)))
  }
  return out
}
