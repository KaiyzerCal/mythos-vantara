SET lock_timeout = '3s';
SET statement_timeout = '60s';

CREATE OR REPLACE FUNCTION public.cron_job_names()
RETURNS setof text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, cron, pg_temp
AS $$
  select jobname::text from cron.job where active order by jobname;
$$;

REVOKE ALL ON FUNCTION public.cron_job_names() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cron_job_names() TO service_role;