-- Allow an approved School Admin to have an active platform account before school assignment.
ALTER TABLE public.school_admin_applications
  DROP CONSTRAINT IF EXISTS school_admin_application_assignment_check;

ALTER TABLE public.school_admin_applications
  ADD CONSTRAINT school_admin_application_assignment_check CHECK (
    (status = 'approved' AND (
      (assigned_school_id IS NULL AND permissions IS NULL)
      OR (assigned_school_id IS NOT NULL AND permissions IS NOT NULL)
    ))
    OR (status <> 'approved' AND assigned_school_id IS NULL AND permissions IS NULL)
  );

CREATE INDEX IF NOT EXISTS school_admin_applications_unassigned_idx
  ON public.school_admin_applications (status, reviewed_at DESC)
  WHERE status = 'approved' AND assigned_school_id IS NULL;
