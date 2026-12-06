-- PURPOSE: Add the per-shift late grace (minutes) that only the Admin digest reads.
ALTER TABLE schedule_shifts ADD COLUMN grace_minutes smallint NOT NULL DEFAULT 10 CHECK (grace_minutes BETWEEN 0 AND 120);
