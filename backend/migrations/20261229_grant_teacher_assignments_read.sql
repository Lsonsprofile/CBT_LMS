-- The School Admin academic screen reads platform-approved teacher-to-school
-- assignments to list teachers eligible for subject assignment. Keep this
-- privilege read-only; school scoping remains enforced by the query's school_id.
GRANT SELECT ON TABLE public.teacher_assignments TO kidstech_app;
