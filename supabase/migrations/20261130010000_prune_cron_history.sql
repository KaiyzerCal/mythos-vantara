-- Keep the scheduled-job run history to 3 days.
-- cron.job_run_details had grown to ~255,000 rows / 346 MB (more than half the database) and was never pruned. On the
-- Tiny instance the constant read/write churn contributed to the disk I/O allowance running out, which froze the
-- database twice (2026-11-23 and 2026-11-30). The old rows were deleted in batches when this was applied; this
-- migration records the job that keeps it small. Re-runnable.
SET lock_timeout = '3s';
SET statement_timeout = '60s';

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'cron-history-prune') THEN
    PERFORM cron.unschedule('cron-history-prune');
  END IF;
  PERFORM cron.schedule('cron-history-prune', '35 4 * * *',
    $cmd$ DELETE FROM cron.job_run_details WHERE start_time < now() - interval '3 days' $cmd$);
END $$;
