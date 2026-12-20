-- PURPOSE: Password reset through the Admin: requests from people who cannot receive the reset email, and a hashed attempt log for rate limits.
CREATE TABLE access_reset_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id uuid NOT NULL REFERENCES access_employees(id),
  company text NOT NULL REFERENCES access_companies(code),
  note text NOT NULL DEFAULT '' CHECK (length(note) <= 300),
  status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','ISSUED','REJECTED','EXPIRED')),
  decided_by uuid REFERENCES access_employees(id),
  decision_reason text,
  ip_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  decided_at timestamptz
);
CREATE UNIQUE INDEX access_reset_one_pending_idx ON access_reset_requests(employee_id) WHERE status = 'PENDING';
CREATE INDEX access_reset_company_idx ON access_reset_requests(company, status, created_at DESC);

-- One row per accepted public request; only salted hashes, never the address or the identifier.
CREATE TABLE access_reset_attempts (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  ip_hash text NOT NULL,
  id_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX access_reset_attempts_ip_idx ON access_reset_attempts(ip_hash, created_at);
CREATE INDEX access_reset_attempts_id_idx ON access_reset_attempts(id_hash, created_at);
