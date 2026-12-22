// PURPOSE: Wrap the deployed ELT Attendance portal as an Android app; the portal keeps its server API routes.
import type { CapacitorConfig } from '@capacitor/cli'

// The Next.js portal needs its server (API routes, auth), so the app loads the HTTPS deployment rather than a static export.
const url = process.env.ELT_PORTAL_URL
if (!url?.startsWith('https://')) throw new Error('Set ELT_PORTAL_URL to the deployed https:// portal origin before running cap commands')

// BRAND picks the app: 'elt' (default) or 'growbro'. The Gradle flavor sets the real applicationId and launcher name.
const brand = process.env.BRAND ?? 'elt'
if (brand !== 'elt' && brand !== 'growbro') throw new Error('BRAND must be elt or growbro')
const growbro = brand === 'growbro'

const config: CapacitorConfig = {
  appId: 'com.elt.attendance.portal',
  appName: growbro ? 'Growbro Attendance' : 'HR Flow',
  webDir: 'www',
  server: { url, cleartext: false, errorPath: 'index.html' },
  // Show the alert even while the app is open.
  plugins: { PushNotifications: { presentationOptions: ['alert', 'sound'] } },
  android: { backgroundColor: growbro ? '#f0fdf4' : '#fff7f3' },
}
export default config
