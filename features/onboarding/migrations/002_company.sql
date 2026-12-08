-- PURPOSE: One onboarding policy history per company; existing policies belong to ELT.
ALTER TABLE onboarding_policies ADD COLUMN company text NOT NULL DEFAULT 'ELT' REFERENCES access_companies(code);
CREATE INDEX onboarding_policies_company_idx ON onboarding_policies(company, version DESC);
