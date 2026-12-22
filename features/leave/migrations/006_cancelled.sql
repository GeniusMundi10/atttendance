-- PURPOSE: An employee can roll back a leave request that is still pending; the row stays as CANCELLED and the step is logged.
ALTER TABLE leave_requests DROP CONSTRAINT leave_requests_status_check;
ALTER TABLE leave_requests ADD CONSTRAINT leave_requests_status_check CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED'));
ALTER TABLE leave_decisions DROP CONSTRAINT leave_decisions_to_status_check;
ALTER TABLE leave_decisions ADD CONSTRAINT leave_decisions_to_status_check CHECK (to_status IN ('APPROVED', 'REJECTED', 'CANCELLED'));
DROP INDEX leave_requests_employee_type_idx;
CREATE INDEX leave_requests_employee_type_idx ON leave_requests (employee_id, leave_type, work_date) WHERE status IN ('PENDING', 'APPROVED');
