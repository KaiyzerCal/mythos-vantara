SET lock_timeout = '3s';
SET statement_timeout = '60s';

CREATE TABLE IF NOT EXISTS public.system_health_readings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  recorded_at timestamptz NOT NULL DEFAULT now(),
  source text NOT NULL DEFAULT 'snapshot',
  io_budget_pct numeric,
  db_bytes bigint,
  job_history_bytes bigint,
  job_history_rows bigint,
  oldest_job_run timestamptz,
  connections integer,
  max_connections integer,
  active_jobs integer,
  failed_runs_24h integer
);
CREATE INDEX IF NOT EXISTS system_health_readings_recorded_at_idx ON public.system_health_readings (recorded_at DESC);
ALTER TABLE public.system_health_readings ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION public.system_health_current()
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE r jsonb;
BEGIN
  SELECT jsonb_build_object(
    'db_bytes', pg_database_size(current_database()),
    'job_history_bytes', pg_total_relation_size('cron.job_run_details'),
    'job_history_rows', (SELECT count(*) FROM cron.job_run_details),
    'oldest_job_run', (SELECT min(start_time) FROM cron.job_run_details),
    'connections', (SELECT count(*) FROM pg_stat_activity),
    'max_connections', current_setting('max_connections')::int,
    'active_jobs', (SELECT count(*) FROM cron.job WHERE active),
    'failed_runs_24h', (SELECT count(*) FROM cron.job_run_details WHERE status = 'failed' AND start_time > now() - interval '24 hours')
  ) INTO r;
  RETURN r;
END $$;
REVOKE EXECUTE ON FUNCTION public.system_health_current() FROM public, anon, authenticated;

CREATE OR REPLACE FUNCTION public.system_health_snapshot()
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE c jsonb := public.system_health_current();
BEGIN
  INSERT INTO public.system_health_readings (db_bytes, job_history_bytes, job_history_rows, oldest_job_run, connections, max_connections, active_jobs, failed_runs_24h)
  VALUES ((c->>'db_bytes')::bigint, (c->>'job_history_bytes')::bigint, (c->>'job_history_rows')::bigint, (c->>'oldest_job_run')::timestamptz,
          (c->>'connections')::int, (c->>'max_connections')::int, (c->>'active_jobs')::int, (c->>'failed_runs_24h')::int);
  DELETE FROM public.system_health_readings WHERE recorded_at < now() - interval '30 days';
END $$;
REVOKE EXECUTE ON FUNCTION public.system_health_snapshot() FROM public, anon, authenticated;

CREATE OR REPLACE FUNCTION public.get_system_health()
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE operator_id uuid;
BEGIN
  SELECT id INTO operator_id FROM public.profiles ORDER BY created_at ASC LIMIT 1;
  IF auth.uid() IS NULL OR operator_id IS NULL OR auth.uid() <> operator_id THEN
    RETURN jsonb_build_object('error', 'forbidden');
  END IF;
  RETURN jsonb_build_object(
    'current', public.system_health_current(),
    'io_budget', (SELECT jsonb_build_object('pct', io_budget_pct, 'recorded_at', recorded_at) FROM public.system_health_readings WHERE io_budget_pct IS NOT NULL ORDER BY recorded_at DESC LIMIT 1),
    'history', (SELECT coalesce(jsonb_agg(row_to_json(h) ORDER BY h.recorded_at), '[]'::jsonb) FROM (
       SELECT recorded_at, io_budget_pct, db_bytes, job_history_bytes, connections, failed_runs_24h
       FROM public.system_health_readings WHERE recorded_at > now() - interval '14 days') h)
  );
END $$;
REVOKE EXECUTE ON FUNCTION public.get_system_health() FROM public, anon;
GRANT EXECUTE ON FUNCTION public.get_system_health() TO authenticated;

DO $$ BEGIN
  PERFORM cron.unschedule('system-health-snapshot') WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'system-health-snapshot');
  PERFORM cron.schedule('system-health-snapshot', '5 */6 * * *', 'SELECT public.system_health_snapshot();');
END $$;

SELECT public.system_health_snapshot();