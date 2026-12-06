-- PURPOSE: Add work type to employees and an audit trail for HR employee management.
ALTER TABLE access_employees
  ADD COLUMN work_type text NOT NULL DEFAULT 'OFFICE' CHECK (work_type IN ('OFFICE','FIELD','WFH'));

CREATE TABLE access_employee_audit (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  employee_id uuid NOT NULL REFERENCES access_employees(id),
  actor_employee_id uuid NOT NULL REFERENCES access_employees(id),
  action text NOT NULL CHECK (length(action) BETWEEN 1 AND 40),
  detail jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX access_employee_audit_employee_idx ON access_employee_audit(employee_id, id DESC);
