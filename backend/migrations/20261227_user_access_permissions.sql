ALTER TABLE public.platform_admins
  ADD COLUMN IF NOT EXISTS is_super_admin BOOLEAN NOT NULL DEFAULT FALSE;

-- The original bootstrap Platform Admin becomes the initial Super Admin.
UPDATE public.platform_admins
SET is_super_admin = TRUE
WHERE id = (
  SELECT id FROM public.platform_admins ORDER BY created_at ASC, id ASC LIMIT 1
)
AND NOT EXISTS (
  SELECT 1 FROM public.platform_admins WHERE is_super_admin = TRUE
);

CREATE UNIQUE INDEX IF NOT EXISTS platform_admins_single_super_admin_idx
  ON public.platform_admins (is_super_admin)
  WHERE is_super_admin = TRUE;

CREATE TABLE IF NOT EXISTS public.user_access_permissions (
  user_id UUID PRIMARY KEY REFERENCES public.users(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('school_admin', 'teacher', 'student')),
  permissions JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(permissions) = 'object'),
  granted_by UUID NOT NULL REFERENCES public.platform_admins(id),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

GRANT SELECT, INSERT, UPDATE, DELETE ON public.user_access_permissions TO kidstech_app;

CREATE INDEX IF NOT EXISTS user_access_permissions_role_idx
  ON public.user_access_permissions (role, updated_at DESC);

-- Carry forward existing School Admin grants using the new permission keys.
INSERT INTO public.user_access_permissions (user_id, role, permissions, granted_by)
SELECT account.id, 'school_admin',
       jsonb_build_object(
         'dashboard.view', COALESCE(application.permissions -> 'viewDashboard', 'false'::jsonb),
         'students.view', COALESCE(application.permissions -> 'viewStudents', 'false'::jsonb),
         'students.create', COALESCE(application.permissions -> 'registerStudents', 'false'::jsonb),
         'students.edit', COALESCE(application.permissions -> 'editStudents', 'false'::jsonb),
         'students.delete', COALESCE(application.permissions -> 'deleteStudents', 'false'::jsonb),
         'students.reset_password', COALESCE(application.permissions -> 'resetStudentPasswords', 'false'::jsonb),
         'teachers.view', COALESCE(application.permissions -> 'viewTeachers', 'false'::jsonb),
         'teachers.approve', COALESCE(application.permissions -> 'approveTeachers', 'false'::jsonb),
         'teachers.reject', COALESCE(application.permissions -> 'rejectTeachers', 'false'::jsonb),
         'academics.view', COALESCE(application.permissions -> 'manageClasses', 'false'::jsonb),
         'academics.manage_courses', COALESCE(application.permissions -> 'manageCourses', 'false'::jsonb),
         'academics.manage_subjects', COALESCE(application.permissions -> 'manageSubjects', 'false'::jsonb),
         'academics.assign_students', COALESCE(application.permissions -> 'assignStudentsToClasses', 'false'::jsonb),
         'academics.assign_teachers', COALESCE(application.permissions -> 'manageTeacherSubjects', 'false'::jsonb),
         'exams.manage', COALESCE(application.permissions -> 'manageExaminations', 'false'::jsonb),
         'results.view', COALESCE(application.permissions -> 'viewResults', 'false'::jsonb),
         'settings.manage', COALESCE(application.permissions -> 'manageSchoolSettings', 'false'::jsonb)
       ),
       admin.id
FROM public.school_admin_applications AS application
JOIN public.school_admin_identity_registry AS identity
  ON identity.application_id = application.id
JOIN public.users AS account
  ON account.id = identity.user_id AND account.role = 'school_admin'
CROSS JOIN LATERAL (
  SELECT id FROM public.platform_admins ORDER BY created_at ASC LIMIT 1
) AS admin
WHERE application.status = 'approved'
  AND application.assigned_school_id IS NOT NULL
  AND application.permissions IS NOT NULL
ON CONFLICT (user_id) DO NOTHING;
