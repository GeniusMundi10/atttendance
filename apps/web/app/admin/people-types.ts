// PURPOSE: Employee-management types from the server (type-only) plus the client's work-type labels.
import type { WorkType } from '../../../../features/access/employees.ts'
export type { EmployeeDetail, EmployeeRow, WorkType } from '../../../../features/access/employees.ts'

export const WORK_TYPES = ['OFFICE', 'FIELD', 'WFH'] as const satisfies readonly WorkType[]
export const WORK_LABELS: Record<WorkType, string> = { OFFICE: 'Office', FIELD: 'Field', WFH: 'Work from home' }
