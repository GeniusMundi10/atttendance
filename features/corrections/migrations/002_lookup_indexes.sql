-- PURPOSE: Index corrections by employee and the days of each request.
CREATE INDEX IF NOT EXISTS correction_requests_employee_idx ON correction_requests(employee_id);
CREATE INDEX IF NOT EXISTS correction_days_request_idx ON correction_days(request_id);
