// PURPOSE: Serve AdminFlow's connection under /api/adminflow/ (health, access, session, people). Open to the internet on purpose: every request must carry AdminFlow's signature and works once.
import { transaction } from '../../platform/db.ts'
import { adapter } from './adapter.ts'
import { ADMINFLOW_PUBLIC_KEY, APPLICATION_KEY } from './config.ts'
import { createConnector } from './kit/connector.ts'

/** `publicKey` is replaced only in tests. */
export const adminflowApi = (request: Request, publicKey = ADMINFLOW_PUBLIC_KEY): Promise<Response> => createConnector({
  publicKey,
  adapters: { [APPLICATION_KEY]: adapter },
  // Requests are valid for five minutes, so older values can go.
  useOnce: value => transaction(async tx => {
    await tx.query("DELETE FROM adminflow_used_requests WHERE used_at < now() - interval '15 minutes'")
    return (await tx.query('INSERT INTO adminflow_used_requests (value) VALUES ($1) ON CONFLICT DO NOTHING RETURNING 1', [value])).rows.length === 1
  }),
})(request)
