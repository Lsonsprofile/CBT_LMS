-- Record the exact policy versions accepted by each School Admin applicant.
ALTER TABLE public.school_admin_applications
  ADD COLUMN IF NOT EXISTS terms_version VARCHAR(32),
  ADD COLUMN IF NOT EXISTS privacy_version VARCHAR(32),
  ADD COLUMN IF NOT EXISTS acceptable_use_version VARCHAR(32),
  ADD COLUMN IF NOT EXISTS policies_accepted_at TIMESTAMPTZ;

ALTER TABLE public.school_admin_applications
  ADD CONSTRAINT school_admin_applications_policy_acceptance_check
  CHECK (
    (terms_version IS NULL AND privacy_version IS NULL
      AND acceptable_use_version IS NULL AND policies_accepted_at IS NULL)
    OR
    (terms_version IS NOT NULL AND privacy_version IS NOT NULL
      AND acceptable_use_version IS NOT NULL AND policies_accepted_at IS NOT NULL)
  );
