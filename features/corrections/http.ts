// PURPOSE: Handle authenticated correction requests and per-date decisions under isolated API paths.
import { resolveAuthenticatedSubject } from '../access/access.ts';
import { portalIdentity } from '../../platform/auth.ts';
import { transaction } from '../../platform/db.ts';
import { body, HttpError, json } from '../../platform/http.ts';
import { type CorrectionScope, correctionLimit, createCorrectionRequest, decideCorrectionDay, listCorrectionDays, overrideCorrectionDay, readCorrectionDay } from './corrections.ts';

export async function correctionsApi(request: Request, parts: string[]): Promise<Response> {
  const subject = await portalIdentity(request);
  if (parts.length === 1 && parts[0] === 'requests') {
    if (request.method === 'GET') {
      const query = new URL(request.url).searchParams;
      const name = query.get('scope') ?? 'mine';
      if (!['mine', 'decided', 'review', 'person'].includes(name)) throw new HttpError(400, 'invalid_scope');
      const scope = name === 'review' && query.get('decided') === '1' ? 'review_decided' : name as CorrectionScope;
      return transaction(async tx => {
        const actor = await resolveAuthenticatedSubject(tx, subject);
        return json({ days: await listCorrectionDays(tx, actor, scope, query.get('employeeId') ?? undefined), limit: correctionLimit() });
      });
    }
    if (request.method === 'POST') {
      const data = await body(request);
      return transaction(async tx => {
        const actor = await resolveAuthenticatedSubject(tx, subject);
        return json({ days: await createCorrectionRequest(tx, actor, data) }, 201);
      });
    }
  }
  if (parts.length === 1 && parts[0] === 'day' && request.method === 'GET') {
    const query = new URL(request.url).searchParams;
    return transaction(async tx => json({ day: await readCorrectionDay(tx, await resolveAuthenticatedSubject(tx, subject), query.get('date'), query.get('employeeId') ?? undefined) }));
  }
  if (parts.length === 3 && parts[0] === 'days' && (parts[2] === 'decision' || parts[2] === 'override') && request.method === 'POST') {
    const data = await body(request);
    return transaction(async tx => {
      const actor = await resolveAuthenticatedSubject(tx, subject);
      return json({ day: await (parts[2] === 'override' ? overrideCorrectionDay : decideCorrectionDay)(tx, actor, parts[1]!, data) });
    });
  }
  throw new HttpError(404, 'unknown_endpoint');
}
