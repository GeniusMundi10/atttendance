-- PURPOSE: Short leave in half-hour steps, up to 3 h at a time (was whole hours, up to 2). The 8 h a month is unchanged.
ALTER TABLE leave_requests DROP CONSTRAINT leave_requests_short_hours_check;
ALTER TABLE leave_requests ALTER COLUMN short_hours TYPE numeric(2,1);
ALTER TABLE leave_requests ADD CONSTRAINT leave_requests_short_hours_check
  CHECK (short_hours BETWEEN 0.5 AND 3 AND short_hours * 2 = floor(short_hours * 2));
