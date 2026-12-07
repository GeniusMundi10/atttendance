-- PURPOSE: Attendance & Leave Policy leave kinds: half-day paid/unpaid leave, short leave in hours (8 h a month,
-- at most 2 h at a time) and one optional holiday a year against a restricted holiday.
ALTER TABLE leave_requests DROP CONSTRAINT leave_requests_leave_type_check;
ALTER TABLE leave_requests ADD CONSTRAINT leave_requests_leave_type_check
  CHECK (leave_type IN ('PAID', 'UNPAID', 'OPTIONAL', 'SHORT'));
ALTER TABLE leave_requests
  ADD COLUMN portion text NOT NULL DEFAULT 'FULL' CHECK (portion IN ('FULL', 'FIRST_HALF', 'SECOND_HALF')),
  ADD COLUMN short_hours smallint CHECK (short_hours BETWEEN 1 AND 2),
  ADD CONSTRAINT leave_requests_kind_shape CHECK (
    (leave_type = 'SHORT') = (short_hours IS NOT NULL)
    AND (leave_type IN ('PAID', 'UNPAID') OR portion = 'FULL'));
-- Half-day paid leave reserves and uses half of the monthly day.
ALTER TABLE leave_balances
  ALTER COLUMN reserved TYPE numeric(3,1),
  ALTER COLUMN used TYPE numeric(3,1);
CREATE INDEX leave_requests_employee_type_idx ON leave_requests (employee_id, leave_type, work_date) WHERE status <> 'REJECTED';
