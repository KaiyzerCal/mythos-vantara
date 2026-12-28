-- The Oasis: places the operator and residents build together, and what residents do there.
SET lock_timeout = '3s';
SET statement_timeout = '60s';

CREATE TABLE IF NOT EXISTS public.oasis_places (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  name text NOT NULL,
  kind text NOT NULL DEFAULT 'hall',
  about text NOT NULL DEFAULT '',
  proposed_by text NOT NULL DEFAULT 'MAVIS',
  status text NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed','approved','rejected')),
  level int NOT NULL DEFAULT 1 CHECK (level BETWEEN 1 AND 5),
  built_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS public.oasis_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  actor text NOT NULL,
  text text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS oasis_places_user ON public.oasis_places (user_id, created_at);
CREATE INDEX IF NOT EXISTS oasis_events_user ON public.oasis_events (user_id, created_at DESC);

ALTER TABLE public.oasis_places ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.oasis_events ENABLE ROW LEVEL SECURITY;
DO $$ BEGIN
  CREATE POLICY oasis_places_own ON public.oasis_places FOR ALL TO authenticated USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  CREATE POLICY oasis_events_own ON public.oasis_events FOR ALL TO authenticated USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.oasis_places, public.oasis_events TO authenticated;
GRANT ALL ON public.oasis_places, public.oasis_events TO service_role;

-- Residents live a moment at about 10am, 2pm, 6pm and 8pm Eastern.
SELECT cron.schedule('mavis-oasis-life', '20 1,15,19,23 * * *', $cron$
  SELECT net.http_post(
    url := (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'supabase_url') || '/functions/v1/mavis-oasis',
    headers := jsonb_build_object('Content-Type','application/json','Authorization','Bearer ' || (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'service_role_key')),
    body := '{}'::jsonb, timeout_milliseconds := 60000);
$cron$);
