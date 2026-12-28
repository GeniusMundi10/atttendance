// PURPOSE: Serve /api/cliq/: GET "" (own connection), POST connect, POST disconnect, GET people (HR and Admin), and GET callback, where Zoho sends
// the person back. The callback has no portal session: inside the Android app Zoho opens in the phone's browser, so it answers with its own small page.
import { portalIdentity } from '../../platform/auth.ts'
import { transaction } from '../../platform/db.ts'
import { body, HttpError, json } from '../../platform/http.ts'
import { resolveAuthenticatedSubject } from '../access/access.ts'
import type { Actor, QueryClient } from '../access/access.ts'
import { disconnect, finishConnect, listCliq, readCliq, startConnect, type Finish } from './cliq.ts'

const escape = (text: string) => text.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`)
const WORDS: Record<Finish['result'], [string, string]> = {
  connected: ['Cliq is connected', 'Go back to HR Flow. Your status now follows the kiosk.'],
  denied: ['Not connected', 'You did not accept on Zoho’s page. You can try again from HR Flow.'],
  expired: ['This link has expired', 'Go back to HR Flow and tap Connect Cliq again.'],
  failed: ['Could not connect', 'Go back to HR Flow and try again. If it keeps happening, tell HR.'],
  other_account: ['That is another Zoho account', 'Sign in to Zoho with your work email, then try again:'],
}
export function finishPage(end: Finish): Response {
  const [title, text] = WORDS[end.result], good = end.result === 'connected'
  return new Response(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>
<style>body{margin:0;min-height:100dvh;display:grid;place-items:center;background:#1a1917;color:#fff;font:15px/1.5 system-ui,sans-serif;text-align:center}
main{max-width:300px;padding:24px}i{display:grid;place-items:center;width:88px;height:116px;margin:0 auto 24px;border:4px solid ${good ? '#34d36e' : '#ff6330'};border-radius:50%;font:500 32px system-ui}
h1{margin:0 0 8px;font-size:24px;font-weight:500;letter-spacing:-.03em}p{margin:0;color:#c9c3bd}a{display:block;margin-top:28px;padding:14px;border-radius:999px;background:#ff6330;color:#1a1917;font-weight:500;text-decoration:none}</style>
<main><i aria-hidden="true">${good ? '✓' : '!'}</i><h1>${title}</h1><p>${text}${end.result === 'other_account' ? `<br>${escape(end.email)}` : ''}</p><a href="/">Open HR Flow</a></main></html>`,
  { status: good ? 200 : 400, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff' } })
}

export async function cliqApi(request: Request, parts: string[]): Promise<Response> {
  const path = parts.join('/'), url = new URL(request.url), get = request.method === 'GET'
  if (get && path === 'callback') return finishPage(await finishConnect(url.searchParams, url.origin))
  const subject = await portalIdentity(request)
  const run = (work: (tx: QueryClient, actor: Actor) => Promise<unknown>) =>
    transaction(async tx => json(await work(tx, await resolveAuthenticatedSubject(tx, subject))))
  if (get && path === '') return run(readCliq)
  if (get && path === 'people') return run(listCliq)
  if (request.method === 'POST' && (path === 'connect' || path === 'disconnect')) {
    await body(request)
    return run((tx, a) => path === 'connect' ? startConnect(tx, a, subject.email, url.origin) : disconnect(tx, a))
  }
  throw new HttpError(404, 'unknown_endpoint')
}
