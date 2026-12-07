// PURPOSE: Serve monthly attendance report routes under /api/reports/ to verified portal sessions.
import { portalIdentity } from '../../platform/auth.ts'
import { transaction } from '../../platform/db.ts'
import { HttpError, json, uuid } from '../../platform/http.ts'
import { resolveAuthenticatedSubject } from '../access/access.ts'
import { readMonthReport, readTeamMonth } from './report.ts'

/** Routes: GET month?employeeId=&month=YYYY-MM (one person, every day), GET team?month=YYYY-MM (totals for everyone readable). */
export async function reportsApi(request: Request, parts: string[]): Promise<Response> {
  if (request.method !== 'GET' || parts.length !== 1) throw new HttpError(404, 'unknown_endpoint')
  const subject = await portalIdentity(request)
  const q = new URL(request.url).searchParams
  return transaction(async tx => {
    const actor = await resolveAuthenticatedSubject(tx, subject)
    if (parts[0] === 'month') return json(await readMonthReport(tx, actor, { employeeId: uuid(q.get('employeeId') ?? actor.employeeId), month: q.get('month') }))
    if (parts[0] === 'team') return json({ reports: await readTeamMonth(tx, actor, { month: q.get('month') }) })
    throw new HttpError(404, 'unknown_endpoint')
  })
}
