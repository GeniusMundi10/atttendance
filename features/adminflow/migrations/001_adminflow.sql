-- PURPOSE: Let each signed AdminFlow request work once, and let the audit trail hold changes made by AdminFlow (no HR Flow employee made them).
CREATE TABLE adminflow_used_requests (
  value text PRIMARY KEY CHECK (length(value) BETWEEN 1 AND 100),
  used_at timestamptz NOT NULL DEFAULT now()
);
-- Empty means AdminFlow.
ALTER TABLE access_employee_audit ALTER COLUMN actor_employee_id DROP NOT NULL;
