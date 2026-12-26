-- The teacher migration adds a constraint that normally requires every non-teacher
-- account to belong to a school. Approved School Admins may remain unassigned.
ALTER TABLE public.users
  DROP CONSTRAINT IF EXISTS users_non_teacher_requires_school;

ALTER TABLE public.users
  ADD CONSTRAINT users_non_teacher_requires_school
  CHECK (role IN ('teacher', 'school_admin') OR school_id IS NOT NULL);

-- Keep the tenant policy for assigned users while permitting only unassigned
-- School Admin rows outside a tenant. The teacher-specific policy remains separate.
DROP POLICY IF EXISTS users_school_isolation ON public.users;
CREATE POLICY users_school_isolation ON public.users
  USING (
    school_id = NULLIF(current_setting('app.current_school_id', TRUE), '')::UUID
    OR (school_id IS NULL AND role = 'school_admin')
  )
  WITH CHECK (
    school_id = NULLIF(current_setting('app.current_school_id', TRUE), '')::UUID
    OR (school_id IS NULL AND role = 'school_admin')
  );
