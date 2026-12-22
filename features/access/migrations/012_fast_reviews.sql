-- PURPOSE: Same rules as 011, as plpgsql: the plan is kept between calls, where the sql versions were planned again for
-- every person in a list (about 1 ms each, several times a screen).
CREATE OR REPLACE FUNCTION access_manager_of(employee uuid) RETURNS uuid LANGUAGE plpgsql STABLE AS $$
DECLARE found_id uuid;
BEGIN
  SELECT m.manager_id INTO found_id FROM access_manager_reports m JOIN access_employees a ON a.id = m.manager_id AND a.active
    WHERE m.report_id = employee AND m.active ORDER BY m.manager_id LIMIT 1;
  IF found_id IS NULL THEN
    SELECT d.id INTO found_id FROM access_employees e JOIN access_companies c ON c.code = e.company
      JOIN access_employees d ON d.id = c.default_manager_id AND d.active AND d.company = e.company
      WHERE e.id = employee AND d.id <> e.id;
  END IF;
  RETURN found_id;
END $$;

CREATE OR REPLACE FUNCTION access_reviews(reviewer uuid, employee uuid) RETURNS boolean LANGUAGE plpgsql STABLE AS $$
DECLARE manager uuid;
BEGIN
  IF reviewer = employee THEN RETURN false; END IF;
  manager := access_manager_of(employee);
  IF manager IS NOT NULL THEN RETURN manager = reviewer; END IF;
  RETURN EXISTS (SELECT 1 FROM access_operator_roles r WHERE r.employee_id = reviewer AND r.active AND r.role IN ('HR', 'ADMIN'))
    AND access_company_of(reviewer) = access_company_of(employee);
END $$;
