-- PURPOSE: Employee-specific shift timings. An Admin gives one person their own start and end time from a date; weekly off,
-- holidays and late grace still come from the shift they are assigned to. A row with no times returns the person to the shift's
-- own timings from that date. Rows are never deleted, so earlier dates keep the timings they were worked under.
-- IF NOT EXISTS: this may already have been run by hand in the Supabase editor, and `npm run migrate` must still record it.
CREATE TABLE IF NOT EXISTS schedule_employee_timings (
  id uuid PRIMARY KEY,
  employee_id uuid NOT NULL REFERENCES access_employees(id),
  effective_from date NOT NULL,
  start_time time,
  end_time time,
  actor_employee_id uuid NOT NULL REFERENCES access_employees(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (employee_id, effective_from),
  CHECK ((start_time IS NULL) = (end_time IS NULL)),
  CHECK (start_time IS NULL OR end_time >= start_time + interval '1 hour')
);
