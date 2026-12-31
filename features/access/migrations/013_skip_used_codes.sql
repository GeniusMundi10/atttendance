-- PURPOSE: AdminFlow may give an employee any ID, also one the counter has not reached yet. New employees then skip every ID that is taken.
CREATE OR REPLACE FUNCTION access_employee_company_code() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  LOOP
    IF NEW.company <> 'ELT' THEN
      UPDATE access_companies SET next_code = next_code + 1 WHERE code = NEW.company
        RETURNING code_prefix || lpad((next_code - 1)::text, 5, '0') INTO NEW.employee_code;
    END IF;
    EXIT WHEN NOT EXISTS (SELECT 1 FROM access_employees WHERE employee_code = NEW.employee_code);
    IF NEW.company = 'ELT' THEN NEW.employee_code := 'ELT' || lpad(nextval('access_employee_code_seq')::text, 5, '0'); END IF;
  END LOOP;
  RETURN NEW;
END $$;
