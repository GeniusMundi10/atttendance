// PURPOSE: Local copy of the employee-management contract types (contracts/people.md section 8) so the web app does not import server modules.
import type { Department } from '../../../../features/access/profile.ts'

export const WORK_TYPES = ['OFFICE', 'FIELD', 'WFH'] as const
export type WorkType = typeof WORK_TYPES[number]
export const WORK_LABELS: Record<WorkType, string> = { OFFICE: 'Office', FIELD: 'Field', WFH: 'Work from home' }
export type EmployeeRow = { employeeId: string, employeeCode: string, displayName: string, department: Department | null,
  jobTitle: string | null, workType: WorkType, active: boolean, photoUrl: string | null }
export type EmployeeDetail = EmployeeRow & { email: string | null, whatsappNumber: string | null, birthDate: string | null,
  operatorRole: 'HR' | 'ADMIN' | null, faceRegistered: boolean, createdAt: string | null,
  history: { action: string, actorName: string | null, at: string, detail: Record<string, unknown> }[] }
