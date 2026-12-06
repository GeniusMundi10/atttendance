-- PURPOSE: Index the shift and site lookups behind each day's schedule.
CREATE INDEX IF NOT EXISTS schedule_assignments_shift_idx ON schedule_assignments(shift_id);
CREATE INDEX IF NOT EXISTS schedule_assignments_site_idx ON schedule_assignments(site_id);
CREATE INDEX IF NOT EXISTS schedule_holidays_shift_idx ON schedule_holidays(shift_id);
