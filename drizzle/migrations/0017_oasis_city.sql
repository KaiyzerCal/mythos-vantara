-- The Oasis game state: essence, layout, explored land, builders' jobs and friendships, one row per operator.
SET lock_timeout = '3s';
SET statement_timeout = '60s';

CREATE TABLE IF NOT EXISTS public.oasis_city (
  user_id uuid PRIMARY KEY,
  state jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.oasis_city ENABLE ROW LEVEL SECURITY;
DO $$ BEGIN
  CREATE POLICY oasis_city_own ON public.oasis_city FOR ALL TO authenticated USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.oasis_city TO authenticated;
GRANT ALL ON public.oasis_city TO service_role;
