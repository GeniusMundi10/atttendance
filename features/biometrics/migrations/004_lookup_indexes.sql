-- PURPOSE: Index enrollment codes by the kiosk that issued them.
CREATE INDEX IF NOT EXISTS kiosk_face_enrollment_codes_device_idx ON kiosk_face_enrollment_codes(device_id);
