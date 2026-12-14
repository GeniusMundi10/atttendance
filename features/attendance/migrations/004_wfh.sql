-- PURPOSE: Work from home and field work: the Admin's per-employee switches, allocated day credits and approval requests.
-- attendance_field_grants and access_employees.work_type are no longer read; they stay for history.
ALTER TABLE access_employees
  ADD COLUMN wfh_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN field_enabled boolean NOT NULL DEFAULT false;

-- A ledger: the balance is its sum less the days requested. A negative amount takes credits back.
CREATE TABLE attendance_field_credits (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  employee_id uuid NOT NULL REFERENCES access_employees(id),
  kind text NOT NULL CHECK (kind IN ('WFH','FIELD')),
  amount integer NOT NULL CHECK (amount <> 0),
  reference text NOT NULL CHECK (length(reference) BETWEEN 1 AND 500),
  granted_by uuid NOT NULL REFERENCES access_employees(id),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX attendance_field_credits_employee ON attendance_field_credits (employee_id, kind);

CREATE TABLE attendance_field_requests (
  id uuid PRIMARY KEY,
  employee_id uuid NOT NULL REFERENCES access_employees(id),
  kind text NOT NULL CHECK (kind IN ('WFH','FIELD')),
  work_date date NOT NULL,
  note text NOT NULL,
  status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','APPROVED','REJECTED','CANCELLED')),
  reason text NOT NULL DEFAULT '',
  decided_by uuid REFERENCES access_employees(id),
  decided_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE UNIQUE INDEX attendance_field_requests_day ON attendance_field_requests (employee_id, work_date) WHERE status IN ('PENDING','APPROVED');
CREATE INDEX attendance_field_requests_employee ON attendance_field_requests (employee_id, work_date);
