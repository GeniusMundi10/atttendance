// PURPOSE: Old address of what is now the Profile tab (sign out, face check-in help, photo); kept so saved links still land.
import { redirect } from 'next/navigation'
export default function SettingsPage() { redirect('/profile') }
