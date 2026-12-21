-- PURPOSE: One rule for who handles a person's leave and corrections: their reporting manager, else the company's default manager.
ALTER TABLE access_companies ADD COLUMN default_manager_id uuid REFERENCES access_employees(id);
-- ELT's default is Rajul Jain (code and name must both match, so any other database is left without a default).
UPDATE access_companies SET default_manager_id =
  (SELECT id FROM access_employees WHERE employee_code = 'ELT00058' AND display_name = 'Rajul Jain' AND company = 'ELT' AND active)
  WHERE code = 'ELT';

/* The set manager, else the company default; an inactive manager does not count. NULL for the default manager themself. */
CREATE FUNCTION access_manager_of(employee uuid) RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT COALESCE(
    (SELECT m.manager_id FROM access_manager_reports m JOIN access_employees a ON a.id = m.manager_id AND a.active
      WHERE m.report_id = employee AND m.active ORDER BY m.manager_id LIMIT 1),
    (SELECT d.id FROM access_employees e JOIN access_companies c ON c.code = e.company
       JOIN access_employees d ON d.id = c.default_manager_id AND d.active AND d.company = e.company
      WHERE e.id = employee AND d.id <> e.id))
$$;

/* Only the manager reviews. With no manager at all, that company's active HR and Admins do, so a request is never stuck. */
CREATE FUNCTION access_reviews(reviewer uuid, employee uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT reviewer <> employee AND CASE WHEN access_manager_of(employee) IS NULL
    THEN EXISTS (SELECT 1 FROM access_operator_roles r WHERE r.employee_id = reviewer AND r.active AND r.role IN ('HR', 'ADMIN'))
      AND access_company_of(reviewer) = access_company_of(employee)
    ELSE access_manager_of(employee) = reviewer END
$$;
