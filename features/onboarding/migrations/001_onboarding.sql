-- PURPOSE: Company onboarding policy versions and per-employee onboarding state (only policy acceptance and completion are stored).
CREATE TABLE onboarding_policies (
  version integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  body text NOT NULL CHECK (length(body) BETWEEN 1 AND 20000),
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE onboarding_employees (
  employee_id uuid PRIMARY KEY REFERENCES access_employees(id),
  active boolean NOT NULL DEFAULT true,
  started_by uuid NOT NULL,
  started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  policy_version integer REFERENCES onboarding_policies(version),
  policy_accepted_at timestamptz,
  completed_by uuid,
  completed_at timestamptz,
  CHECK ((policy_version IS NULL) = (policy_accepted_at IS NULL)),
  CHECK ((completed_by IS NULL) = (completed_at IS NULL))
);
CREATE INDEX onboarding_employees_active_idx ON onboarding_employees(started_at) WHERE active AND completed_at IS NULL;
