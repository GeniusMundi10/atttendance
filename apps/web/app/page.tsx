'use client'
// PURPOSE: Home. Employees get their day; HR and Admin get their day on top of every Admin tool, so nothing hides in a menu.
import { useAuth } from './AppShell'
import { Home } from './Home'
import { AdminHome } from './admin/AdminHome'
export default function Page() { return useAuth().operator ? <AdminHome mine /> : <Home /> }
