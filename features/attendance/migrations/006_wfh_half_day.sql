-- PURPOSE: A work from home / field work day can be the first half (morning) or the second half (afternoon) instead of the
-- whole day. A row is still one date; a half day holds half a credit. Rows from before this change are whole days, and the
-- default keeps code that does not know about portions working while it is still deployed.
-- IF NOT EXISTS: the hosted database already got this column by hand, and `npm run migrate` must still record it.
ALTER TABLE attendance_field_requests
  ADD COLUMN IF NOT EXISTS portion text NOT NULL DEFAULT 'FULL' CHECK (portion IN ('FULL','FIRST_HALF','SECOND_HALF'));
