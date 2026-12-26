'use client'
// PURPOSE: Home. Employees get their day; HR, Admins and reporting managers (for their own people) get their day on top of the Admin tools, so nothing hides in a menu.
import { useAuth } from './AppShell'
import { Home } from './Home'
import { AdminHome } from './admin/AdminHome'
export default function Page() { const { operator, manager } = useAuth(); return operator || manager ? <AdminHome mine /> : <Home /> }
