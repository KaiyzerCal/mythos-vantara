SET lock_timeout = '3s'; SET statement_timeout = '60s';
CREATE TABLE IF NOT EXISTS public.db_write_snapshots (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  taken_at timestamptz NOT NULL DEFAULT now(),
  stats_reset timestamptz,
  db_bytes bigint,
  wal_bytes bigint,
  connections int,
  active int,
  lock_waiters int,
  cron_failed_1h int,
  cron_history_rows bigint,
  net_response_rows bigint,
  top_writers jsonb,
  top_queries jsonb
);

SET lock_timeout = '3s'; SET statement_timeout = '60s';
CREATE INDEX IF NOT EXISTS db_write_snapshots_taken_at_idx ON public.db_write_snapshots (taken_at);

SET lock_timeout = '3s'; SET statement_timeout = '60s';
REVOKE ALL ON public.db_write_snapshots FROM PUBLIC, anon, authenticated;

SET lock_timeout = '3s'; SET statement_timeout = '60s';
GRANT ALL ON public.db_write_snapshots TO service_role;

SET lock_timeout = '3s'; SET statement_timeout = '60s';
ALTER TABLE public.db_write_snapshots ENABLE ROW LEVEL SECURITY;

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
     cron_failed_1h, cron_history_rows, net_response_rows, top_writers, top_queries)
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
    v_top_queries
  );

  DELETE FROM public.db_write_snapshots WHERE taken_at < now() - interval '30 days';
END
$fn$;

SET lock_timeout = '3s'; SET statement_timeout = '60s';
REVOKE ALL ON FUNCTION public.record_db_snapshot() FROM PUBLIC, anon, authenticated;

SET lock_timeout = '3s'; SET statement_timeout = '60s';
GRANT EXECUTE ON FUNCTION public.record_db_snapshot() TO service_role;

SET lock_timeout = '3s'; SET statement_timeout = '60s';
DO $do$
BEGIN
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'mavis-db-snapshot-hourly') THEN
    PERFORM cron.unschedule('mavis-db-snapshot-hourly');
  END IF;
  PERFORM cron.schedule('mavis-db-snapshot-hourly', '17 * * * *', 'select public.record_db_snapshot();');
END
$do$;