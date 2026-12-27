SET lock_timeout = '3s';
SET statement_timeout = '60s';
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS default_heygen_avatar_id text,
  ADD COLUMN IF NOT EXISTS default_heygen_voice_id text,
  ADD COLUMN IF NOT EXISTS saved_heygen_avatars jsonb NOT NULL DEFAULT '[]'::jsonb;