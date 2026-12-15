-- Run only against an isolated, empty local PostgreSQL database.
\set ON_ERROR_STOP on
BEGIN;
CREATE TABLE public.skills (id integer PRIMARY KEY, category text, tier integer, proficiency integer);
\ir ../../drizzle/migrations/0006_general_skill_tier_promotion.sql
-- Reapplying must be safe.
\ir ../../drizzle/migrations/0006_general_skill_tier_promotion.sql
INSERT INTO public.skills VALUES
  (1, 'Business', 5, 99),
  (2, 'Business', NULL, 99),
  (3, 'Beyonder', 5, 99),
  (4, 'Business', 6, 98),
  (5, 'Business', 5, 100),
  (6, 'Business', 5, 99);
UPDATE public.skills SET proficiency = CASE id
  WHEN 1 THEN 100 WHEN 2 THEN 100 WHEN 3 THEN 100
  WHEN 4 THEN 3 WHEN 5 THEN 101 WHEN 6 THEN 105 END;
DO $$
DECLARE failures integer;
BEGIN
  SELECT count(*) INTO failures
  FROM (VALUES (1, 6, 0), (2, 1, 0), (3, 5, 100),
               (4, 6, 3), (5, 5, 101), (6, 6, 0)) expected(id, tier, proficiency)
  LEFT JOIN public.skills actual USING (id)
  WHERE actual.id IS NULL OR actual.tier IS DISTINCT FROM expected.tier
    OR actual.proficiency IS DISTINCT FROM expected.proficiency;
  IF failures > 0 THEN RAISE EXCEPTION 'Tier promotion regression: % failing cases', failures; END IF;
END $$;
ROLLBACK;