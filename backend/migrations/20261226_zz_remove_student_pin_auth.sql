-- Remove the retired Student PIN and trusted-device authentication feature.
DROP TABLE IF EXISTS public.student_login_challenges;
DROP TABLE IF EXISTS public.student_trusted_devices;
ALTER TABLE public.users DROP COLUMN IF EXISTS student_pin_hash;
