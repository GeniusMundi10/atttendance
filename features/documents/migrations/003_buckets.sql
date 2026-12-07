-- PURPOSE: Create the two private Storage buckets (profile photos, employee documents) with their size and type limits; no-op without Supabase Storage.
DO $$
BEGIN
  IF to_regclass('storage.buckets') IS NULL THEN RETURN; END IF; -- plain PostgreSQL in tests
  INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types) VALUES
    ('profile-photos', 'profile-photos', false, 2097152, ARRAY['image/jpeg','image/png']),
    ('employee-documents', 'employee-documents', false, 5242880, ARRAY['application/pdf','image/jpeg','image/png'])
  ON CONFLICT (id) DO UPDATE SET public = false, file_size_limit = EXCLUDED.file_size_limit, allowed_mime_types = EXCLUDED.allowed_mime_types;
END $$;
