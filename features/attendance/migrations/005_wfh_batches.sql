-- PURPOSE: One work from home / field work request can cover several days. Each day stays its own row (so approval, credits
-- and punches are per day); batch_id groups the days that were applied for together. A single day's batch_id is its own id.
ALTER TABLE attendance_field_requests ADD COLUMN batch_id uuid;
UPDATE attendance_field_requests SET batch_id = id;
ALTER TABLE attendance_field_requests ALTER COLUMN batch_id SET NOT NULL;
-- Code from before this change inserts one row per request without a batch; the default keeps that working while it is still deployed.
ALTER TABLE attendance_field_requests ALTER COLUMN batch_id SET DEFAULT gen_random_uuid();
CREATE INDEX attendance_field_requests_batch ON attendance_field_requests (batch_id);
