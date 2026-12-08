-- PURPOSE: Partition people by company (ELT, Growbro): per-company employee codes, signup company, default site.
CREATE TABLE access_companies (
  code text PRIMARY KEY CHECK (code ~ '^[A-Z]{2,12}$'),
  name text NOT NULL,
  code_prefix text NOT NULL,
  next_code integer NOT NULL DEFAULT 1,
  default_site_id uuid REFERENCES access_sites(id)
);
INSERT INTO access_companies (code, name, code_prefix) VALUES ('ELT', 'ELT Corporate', 'ELT'), ('GROWBRO', 'Growbro.ai', 'GB');
ALTER TABLE access_companies ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE access_companies FROM PUBLIC;
DO $$ DECLARE r text; BEGIN
  FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN EXECUTE format('REVOKE ALL ON TABLE access_companies FROM %I', r); END IF;
  END LOOP;
END $$;

ALTER TABLE access_employees ADD COLUMN company text NOT NULL DEFAULT 'ELT' REFERENCES access_companies(code);
ALTER TABLE access_signup_requests ADD COLUMN company text NOT NULL DEFAULT 'ELT' REFERENCES access_companies(code);
CREATE INDEX access_employees_company_idx ON access_employees(company);

-- ELT keeps its sequence default; other companies number from their own counter (an unused ELT number is a harmless gap).
CREATE FUNCTION access_employee_company_code() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.company <> 'ELT' THEN
    UPDATE access_companies SET next_code = next_code + 1 WHERE code = NEW.company
      RETURNING code_prefix || lpad((next_code - 1)::text, 5, '0') INTO NEW.employee_code;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER access_employee_company_code BEFORE INSERT ON access_employees
  FOR EACH ROW EXECUTE FUNCTION access_employee_company_code();

CREATE FUNCTION access_company_of(employee uuid) RETURNS text LANGUAGE sql STABLE AS
  $$ SELECT company FROM access_employees WHERE id = employee $$;
