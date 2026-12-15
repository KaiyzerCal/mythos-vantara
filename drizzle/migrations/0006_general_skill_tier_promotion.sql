SET lock_timeout = '3s';
SET statement_timeout = '60s';
CREATE OR REPLACE FUNCTION public.skill_tier_promote_on_max() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- General (non-Beyonder) skills only: crossing 100% moves up a tier and starts over.
  -- Writers that carry overflow (the quest path) set a value under 100 themselves and never reach this branch.
  IF NEW.category <> 'Beyonder' AND NEW.proficiency >= 100 AND OLD.proficiency < 100 THEN
    NEW.tier := COALESCE(OLD.tier, 0) + 1;
    NEW.proficiency := 0;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS skill_tier_promote_on_max ON public.skills;
CREATE TRIGGER skill_tier_promote_on_max BEFORE UPDATE OF proficiency ON public.skills FOR EACH ROW EXECUTE FUNCTION public.skill_tier_promote_on_max();