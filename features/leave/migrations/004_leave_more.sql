-- PURPOSE: Leave over several days (batch), a short-leave start time and an optional attachment; leave-attachments bucket.
ALTER TABLE leave_requests
  ADD COLUMN batch_id uuid,
  ADD COLUMN short_start time,
  ADD COLUMN attachment_path text CHECK (attachment_path IS NULL OR length(attachment_path) <= 300),
  ADD CONSTRAINT leave_requests_short_start_kind CHECK (short_start IS NULL OR leave_type = 'SHORT');
CREATE INDEX leave_requests_batch_idx ON leave_requests(batch_id) WHERE batch_id IS NOT NULL;
DO $$
BEGIN
  IF to_regclass('storage.buckets') IS NULL THEN RETURN; END IF; -- plain PostgreSQL in tests
  INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
  VALUES ('leave-attachments', 'leave-attachments', false, 5242880, ARRAY['application/pdf','image/jpeg','image/png'])
  ON CONFLICT (id) DO UPDATE SET public = false, file_size_limit = EXCLUDED.file_size_limit, allowed_mime_types = EXCLUDED.allowed_mime_types;
END $$;
