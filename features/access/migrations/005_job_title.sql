-- PURPOSE: Give each employee an optional role (job title such as "Sales Executive"), set by HR next to their department.
ALTER TABLE access_employees
  ADD COLUMN job_title text CHECK (job_title IS NULL OR length(btrim(job_title)) BETWEEN 1 AND 80);
