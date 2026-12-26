-- lovable-cron-fallback-reviewed: ten-minute snapshots capture the lead-up to recurring database stalls
-- The database stalls about once a day and the hourly snapshot job stops when it does, so it never shows the lead-up.
-- This records every 10 minutes and adds disk-read counters (blocks read from disk vs found in cache, temp-file bytes, and the
-- tables doing the most disk reads), which is what a disk budget is spent on. Re-runnable: every statement is IF NOT EXISTS /
-- OR REPLACE / guarded.

SET lock_timeout = '3s'; SET statement_timeout = '60s';
ALTER TABLE public.db_write_snapshots
  ADD COLUMN IF NOT EXISTS blks_read bigint,
  ADD COLUMN IF NOT EXISTS blks_hit bigint,
  ADD COLUMN IF NOT EXISTS temp_bytes bigint,
  ADD COLUMN IF NOT EXISTS top_readers jsonb;

SET lock_timeout = '3s'; SET statement_timeout = '60s';
CREATE OR REPLACE FUNCTION public.record_db_snapshot()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $fn$
DECLARE
  v_top_writers jsonb;
  v_top_queries jsonb;
  v_top_readers jsonb;
BEGIN
  SELECT jsonb_agg(jsonb_build_object(
           'table', t.schemaname || '.' || t.relname,
           'ins', t.n_tup_ins, 'upd', t.n_tup_upd, 'del', t.n_tup_del,
           'dead', t.n_dead_tup,
           'size_bytes', pg_total_relation_size(t.relid))
         ORDER BY t.writes DESC)
    INTO v_top_writers
    FROM (SELECT s.*, (s.n_tup_ins + s.n_tup_upd + s.n_tup_del) AS writes
            FROM pg_stat_user_tables s
           ORDER BY (s.n_tup_ins + s.n_tup_upd + s.n_tup_del) DESC
           LIMIT 10) t;

  -- The tables that read the most blocks from disk (not cache), with how often they were scanned in full.
  SELECT jsonb_agg(jsonb_build_object(
           'table', r.relname,
           'disk_reads', r.reads,
           'cache_hits', r.hits,
           'seq_scans', r.seq_scan,
           'live_rows', r.n_live_tup,
           'size_bytes', pg_relation_size(r.relid))
         ORDER BY r.reads DESC)
    INTO v_top_readers
    FROM (SELECT io.relid, io.relname,
                 (io.heap_blks_read + coalesce(io.idx_blks_read, 0)) AS reads,
                 (io.heap_blks_hit + coalesce(io.idx_blks_hit, 0)) AS hits,
                 st.seq_scan, st.n_live_tup
            FROM pg_statio_user_tables io
            JOIN pg_stat_user_tables st ON st.relid = io.relid
           ORDER BY (io.heap_blks_read + coalesce(io.idx_blks_read, 0)) DESC
           LIMIT 5) r;

  BEGIN
    SELECT jsonb_agg(jsonb_build_object(
             'q', left(regexp_replace(x.query, '\s+', ' ', 'g'), 120),
             'calls', x.calls,
             'total_ms', round(x.total_exec_time::numeric),
             'rows', x.rows,
             'wal_bytes', x.wal_bytes)
           ORDER BY x.grp, x.rn)
      INTO v_top_queries
      FROM (
        (SELECT 1 AS grp, row_number() OVER (ORDER BY total_exec_time DESC) AS rn,
                query, calls, total_exec_time, rows, wal_bytes
           FROM extensions.pg_stat_statements
          ORDER BY total_exec_time DESC LIMIT 5)
        UNION ALL
        (SELECT 2 AS grp, row_number() OVER (ORDER BY wal_bytes DESC) AS rn,
                query, calls, total_exec_time, rows, wal_bytes
           FROM extensions.pg_stat_statements
          ORDER BY wal_bytes DESC LIMIT 5)
      ) x;
  EXCEPTION WHEN OTHERS THEN
    v_top_queries := NULL;
  END;

  INSERT INTO public.db_write_snapshots
    (stats_reset, db_bytes, wal_bytes, connections, active, lock_waiters,
     cron_failed_1h, cron_history_rows, net_response_rows, top_writers, top_queries,
     blks_read, blks_hit, temp_bytes, top_readers)
  VALUES (
    (SELECT d.stats_reset FROM pg_stat_database d WHERE d.datname = current_database()),
    pg_database_size(current_database()),
    coalesce((SELECT sum(size) FROM pg_ls_waldir()), 0),
    (SELECT count(*) FROM pg_stat_activity),
    (SELECT count(*) FROM pg_stat_activity WHERE state = 'active'),
    (SELECT count(*) FROM pg_stat_activity WHERE wait_event_type = 'Lock'),
    (SELECT count(*) FROM cron.job_run_details WHERE status = 'failed' AND start_time > now() - interval '1 hour'),
    (SELECT count(*) FROM cron.job_run_details),
    (SELECT count(*) FROM net._http_response),
    v_top_writers,
    v_top_queries,
    (SELECT d.blks_read FROM pg_stat_database d WHERE d.datname = current_database()),
    (SELECT d.blks_hit FROM pg_stat_database d WHERE d.datname = current_database()),
    (SELECT d.temp_bytes FROM pg_stat_database d WHERE d.datname = current_database()),
    v_top_readers
  );

  -- Ten-minute rows add up faster than hourly ones did, so keep two weeks, not thirty days.
  DELETE FROM public.db_write_snapshots WHERE taken_at < now() - interval '14 days';
END
$fn$;

SET lock_timeout = '3s'; SET statement_timeout = '60s';
REVOKE ALL ON FUNCTION public.record_db_snapshot() FROM PUBLIC, anon, authenticated;

SET lock_timeout = '3s'; SET statement_timeout = '60s';
GRANT EXECUTE ON FUNCTION public.record_db_snapshot() TO service_role;

-- Reschedule: the job is renamed so its name stays true. Minutes are staggered away from the other jobs.
SET lock_timeout = '3s'; SET statement_timeout = '60s';
DO $do$
BEGIN
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'mavis-db-snapshot-hourly') THEN
    PERFORM cron.unschedule('mavis-db-snapshot-hourly');
  END IF;
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'mavis-db-snapshot-10m') THEN
    PERFORM cron.unschedule('mavis-db-snapshot-10m');
  END IF;
  PERFORM cron.schedule('mavis-db-snapshot-10m', '9,19,29,39,49,59 * * * *', 'select public.record_db_snapshot();');
END
$do$;