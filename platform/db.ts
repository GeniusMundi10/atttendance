// PURPOSE: Supply one connection pool and a transaction boundary for feature composition.
import pg, { type PoolClient } from 'pg'

let pool: pg.Pool | undefined
export function database() {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required')
  // Keep per-process connections low in production because serverless instances scale independently;
  // there the function sits next to the database (bom1), so a request holds a connection for milliseconds.
  // A dev machine is ~230 ms per round trip away and a new connection costs ~2.5 s, so it gets more
  // connections and both keep idle ones for a minute instead of reconnecting after every pause.
  return pool ??= new pg.Pool({connectionString: process.env.DATABASE_URL,
    max: process.env.NODE_ENV === 'production' ? 2 : 6,
    connectionTimeoutMillis: 15000, idleTimeoutMillis: 60000, allowExitOnIdle: true})
}

export async function transaction<T>(work: (client: PoolClient) => Promise<T>, source = database()) {
  const client = await source.connect()
  let discard = false
  try {
    await client.query('BEGIN')
    const result = await work(client)
    await client.query('COMMIT')
    return result
  } catch (error) {
    try { await client.query('ROLLBACK') } catch { discard = true }
    throw error
  } finally { client.release(discard) }
}
