// PURPOSE: Tell whether this website is on AdminFlow's own domain; browsers send AdminFlow's login cookie only there.

/** adminflow.example.com and hrflow.example.com share a domain; hrflow.vercel.app does not. The same host counts too (localhost while developing). */
export function sharesDomain(host: string, adminflowUrl: string): boolean {
  let other: string
  try { other = new URL(adminflowUrl).hostname } catch { return false }
  const parent = other.split('.').slice(1).join('.')
  return host === other || (parent.includes('.') && host.endsWith('.' + parent))
}
