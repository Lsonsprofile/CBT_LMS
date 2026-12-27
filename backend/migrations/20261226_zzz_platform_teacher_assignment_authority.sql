-- Retire the duplicate School Admin class-teacher assignment path.
-- Platform Admin's teacher_assignments table is the sole authority for
-- assigning a teacher to a school and, when applicable, a class.
-- Keep the legacy table and its rows for audit/recovery; the application
-- no longer reads or writes it.
REVOKE ALL ON public.class_teacher_assignments FROM kidstech_app;
