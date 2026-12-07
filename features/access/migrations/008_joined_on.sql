-- PURPOSE: HR-set joining date; the optional holiday needs three completed months of service.
ALTER TABLE access_employees ADD COLUMN joined_on date CHECK (joined_on >= '2000-01-01');
