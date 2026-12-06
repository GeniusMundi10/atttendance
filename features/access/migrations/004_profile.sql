-- PURPOSE: Add employee department, birth date and profile photo paths to access_employees.
ALTER TABLE access_employees
  ADD COLUMN department text CHECK (department IN ('SALES','MARKETING','OPERATIONS','HR','ADMIN','ACCOUNTS','TECH','FOUNDERS_OFFICE')),
  ADD COLUMN birth_date date CHECK (birth_date >= '1940-01-01'),
  ADD COLUMN photo_path text,
  ADD COLUMN pending_photo_path text;
