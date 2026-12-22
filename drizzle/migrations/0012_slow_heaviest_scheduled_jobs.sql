SET lock_timeout = '3s';
SET statement_timeout = '60s';

-- Lower background load on the Tiny instance: change only the schedule of the
-- five heaviest jobs. Job names and commands are left untouched. Re-runnable.
DO $$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT j.jobid, v.new_schedule
    FROM (VALUES
      ('mavis-smoke-rolling-10m', '39 */6 * * *'),
      ('mavis-action-processor',  '1,31 * * * *'),
      ('mavis-ambient-monitor',   '4,34 * * * *'),
      ('mavis-embed-backfill-5m', '16,46 * * * *'),
      ('mavis-so-scheduler',      '22,52 * * * *')
    ) AS v(jobname, new_schedule)
    JOIN cron.job j ON j.jobname = v.jobname
    WHERE j.schedule IS DISTINCT FROM v.new_schedule
  LOOP
    PERFORM cron.alter_job(job_id := r.jobid, schedule := r.new_schedule);
  END LOOP;
END $$;