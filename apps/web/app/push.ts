'use client'
// PURPOSE: Inside the Android app, sign this phone up for push notifications, open the right screen when one is tapped, and forget the phone on sign-out.
import { useEffect } from 'react'
import { api } from './AppShell'

const PATH = '/api/notifications'
type PushPlugin = {
  checkPermissions(): Promise<{ receive: string }>, requestPermissions(): Promise<{ receive: string }>, register(): Promise<void>
  createChannel(channel: { id: string, name: string, importance: number, vibration: boolean }): Promise<void>
  addListener(event: string, listener: (data: { value?: string, notification?: { data?: { link?: string } } }) => void): unknown
}
const plugin = () => (window as unknown as { Capacitor?: { Plugins?: { PushNotifications?: PushPlugin } } }).Capacitor?.Plugins?.PushNotifications
// One phone, one page: what the plugin gave us, and who the listener should save it for right now.
let phone = '', listening = false, save: (token: string) => void = () => {}

/** Before signing out, so the next person on this phone does not get this one's messages. */
export async function forgetPhone(token: string) {
  if (phone) await api(PATH + '/devices/remove', token, { method: 'POST', body: JSON.stringify({ token: phone }) }).catch(() => {})
}

async function signUp(push: PushPlugin) {
  let { receive } = await push.checkPermissions()
  if (receive.startsWith('prompt')) receive = (await push.requestPermissions()).receive
  if (receive !== 'granted') return
  if (!listening) {
    listening = true
    // Importance 4 pops up on screen with sound; the person can change it in Android's settings.
    await push.createChannel({ id: 'requests', name: 'Requests and approvals', importance: 4, vibration: true })
    push.addListener('registration', data => { if (data.value) { phone = data.value; save(phone) } })
    push.addListener('pushNotificationActionPerformed', data => { const link = data.notification?.data?.link; if (link && /^\/(?!\/)/.test(link)) window.location.assign(link) })
  }
  await push.register()
}

/** Does nothing in a browser, or until the server has Firebase set up. */
export function usePush(token: string | undefined, approved: boolean) {
  useEffect(() => {
    const push = plugin()
    if (!push || !token || !approved) return
    save = value => { void api(PATH + '/devices', token, { method: 'POST', body: JSON.stringify({ token: value }) }).catch(() => {}) }
    void api<{ push: boolean }>(PATH, token).then(r => r.push ? signUp(push) : undefined).catch(() => {})
  }, [token, approved])
}
