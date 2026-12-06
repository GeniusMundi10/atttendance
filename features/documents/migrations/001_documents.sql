-- PURPOSE: Employee document types, files (private storage paths) and the view/decision audit trail.
CREATE TABLE document_types (
  code text PRIMARY KEY,
  label text NOT NULL,
  required boolean NOT NULL DEFAULT false,
  hr_only boolean NOT NULL DEFAULT false,
  sort smallint NOT NULL
);
INSERT INTO document_types(code,label,required,hr_only,sort) VALUES
  ('AADHAAR','Aadhaar card',true,false,1),
  ('PAN','PAN card',true,false,2),
  ('BANK_PASSBOOK','Bank passbook photo',true,false,3),
  ('ADDRESS_PROOF','Address proof',true,false,4),
  ('OFFER_LETTER','Offer letter',false,true,5),
  ('APPOINTMENT_LETTER','Appointment letter',false,true,6),
  ('EDUCATION','Education certificate',false,false,7),
  ('OTHER','Other',false,false,8);

CREATE TABLE employee_documents (
  id uuid PRIMARY KEY,
  employee_id uuid NOT NULL REFERENCES access_employees(id),
  type text NOT NULL REFERENCES document_types(code),
  storage_path text NOT NULL UNIQUE,
  file_kind text CHECK (file_kind IN ('pdf','jpeg','png')),
  status text NOT NULL DEFAULT 'UPLOADING' CHECK (status IN ('UPLOADING','PENDING','VERIFIED','REJECTED','REPLACED')),
  expires_on date,
  reason text,
  uploaded_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  decided_by uuid,
  decided_at timestamptz,
  CONSTRAINT rejected_needs_reason CHECK (status <> 'REJECTED' OR (reason IS NOT NULL AND btrim(reason) <> ''))
);
CREATE UNIQUE INDEX employee_documents_one_live ON employee_documents(employee_id, type)
  WHERE status IN ('PENDING','VERIFIED') AND type NOT IN ('EDUCATION','OTHER');
CREATE INDEX employee_documents_employee ON employee_documents(employee_id, created_at DESC);

CREATE FUNCTION employee_documents_verified_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status = 'VERIFIED' AND NEW.status <> OLD.status AND (NEW.reason IS NULL OR btrim(NEW.reason) = '') THEN
    RAISE EXCEPTION 'a verified document needs a reason to change status' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER employee_documents_verified_guard BEFORE UPDATE ON employee_documents
  FOR EACH ROW EXECUTE FUNCTION employee_documents_verified_guard();

CREATE TABLE document_audit (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  document_id uuid NOT NULL REFERENCES employee_documents(id),
  actor_employee_id uuid NOT NULL,
  action text NOT NULL CHECK (action IN ('UPLOAD','VIEW','VERIFY','REJECT','REPLACE')),
  note text,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
