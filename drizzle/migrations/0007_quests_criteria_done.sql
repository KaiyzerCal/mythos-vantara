SET lock_timeout = '3s';
SET statement_timeout = '60s';
ALTER TABLE public.quests ADD COLUMN IF NOT EXISTS criteria_done jsonb NOT NULL DEFAULT '[]'::jsonb;