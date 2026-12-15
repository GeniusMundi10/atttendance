// PURPOSE: Employee-management types from the server (type-only) plus labels for the retired work type, still named in change history.
import type { WorkType } from '../../../../features/access/employees.ts'
export type { EmployeeDetail, EmployeeRow, WorkType } from '../../../../features/access/employees.ts'

export const WORK_LABELS: Record<WorkType, string> = { OFFICE: 'Office', FIELD: 'Field', WFH: 'Work from home' }
