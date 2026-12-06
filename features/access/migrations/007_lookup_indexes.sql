-- PURPOSE: Index the employee and site lookups that every request and the kiosk roster join on.
CREATE INDEX IF NOT EXISTS access_subject_links_employee_idx ON access_subject_links(employee_id);
CREATE INDEX IF NOT EXISTS access_signup_requests_employee_idx ON access_signup_requests(employee_id);
CREATE INDEX IF NOT EXISTS access_employee_sites_site_idx ON access_employee_sites(site_id);
