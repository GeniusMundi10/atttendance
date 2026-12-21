// PURPOSE: Give an employee the dates they can request leave on, for the apply calendar.
import { leaveHttp } from '../../../../../../features/leave/http.ts'
export const runtime='nodejs'
export const dynamic='force-dynamic'
export async function GET(request:Request) { return leaveHttp(request,'days') }
