-- PURPOSE: Short leave to the exact minute, 1 minute up to 3 h at a time (was half-hour steps). The 8 h a month is unchanged.
-- Hours keep five decimals, so any whole minute (n/60) is stored closely enough to read back exactly.
ALTER TABLE leave_requests DROP CONSTRAINT leave_requests_short_hours_check;
ALTER TABLE leave_requests ALTER COLUMN short_hours TYPE numeric(7,5);
ALTER TABLE leave_requests ADD CONSTRAINT leave_requests_short_hours_check
  CHECK (round(short_hours * 60) BETWEEN 1 AND 180 AND abs(short_hours * 60 - round(short_hours * 60)) < 0.001);
