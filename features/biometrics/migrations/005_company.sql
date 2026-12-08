-- PURPOSE: Stamp each enrollment request with the employee's company so a claim after a company change is refused.
ALTER TABLE kiosk_face_enrollment_requests ADD COLUMN company text NOT NULL DEFAULT 'ELT' REFERENCES access_companies(code);
