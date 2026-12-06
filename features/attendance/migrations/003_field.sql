-- PURPOSE: Store field-attendance grants and the location evidence of punches made from the employee app.
CREATE TABLE attendance_field_grants (
  id uuid PRIMARY KEY,
  employee_id uuid NOT NULL REFERENCES access_employees(id),
  starts_on date NOT NULL,
  ends_on date NOT NULL,
  granted_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  revoked_at timestamptz,
  CHECK (ends_on >= starts_on)
);
CREATE INDEX attendance_field_grants_active ON attendance_field_grants (employee_id) WHERE revoked_at IS NULL;

CREATE TABLE attendance_field_punches (
  punch_id uuid PRIMARY KEY REFERENCES attendance_punches(punch_id),
  latitude double precision NOT NULL CHECK (latitude BETWEEN -90 AND 90),
  longitude double precision NOT NULL CHECK (longitude BETWEEN -180 AND 180),
  accuracy_m real NOT NULL CHECK (accuracy_m >= 0),
  fix_at timestamptz NOT NULL,
  flags text[] NOT NULL DEFAULT '{}',
  reviewed_by uuid,
  reviewed_at timestamptz,
  review_note text
);
