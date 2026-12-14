SET lock_timeout = '3s';
SET statement_timeout = '60s';

CREATE OR REPLACE FUNCTION public.ability_lock_on_insert() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- An ability is a grandchild of a pathway root: its parent is a sequence (which itself has a parent).
  IF NEW.category = 'Beyonder' AND NEW.parent_skill_id IS NOT NULL
     AND EXISTS (SELECT 1 FROM public.skills p WHERE p.id = NEW.parent_skill_id AND p.parent_skill_id IS NOT NULL AND p.unlocked) THEN
    NEW.unlocked := true;
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION public.ability_lock_follow_sequence() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- A sequence is a child of a pathway root. When it unlocks (or relocks), its abilities follow.
  IF NEW.category = 'Beyonder' AND NEW.parent_skill_id IS NOT NULL AND NEW.unlocked IS DISTINCT FROM OLD.unlocked
     AND EXISTS (SELECT 1 FROM public.skills r WHERE r.id = NEW.parent_skill_id AND r.parent_skill_id IS NULL) THEN
    UPDATE public.skills SET unlocked = NEW.unlocked, updated_at = now()
     WHERE parent_skill_id = NEW.id AND category = 'Beyonder' AND unlocked IS DISTINCT FROM NEW.unlocked;
  END IF;
  RETURN NULL;
END $$;

DROP TRIGGER IF EXISTS skills_ability_lock_insert ON public.skills;
CREATE TRIGGER skills_ability_lock_insert BEFORE INSERT ON public.skills
  FOR EACH ROW EXECUTE FUNCTION public.ability_lock_on_insert();

DROP TRIGGER IF EXISTS skills_ability_lock_follow ON public.skills;
CREATE TRIGGER skills_ability_lock_follow AFTER UPDATE OF unlocked ON public.skills
  FOR EACH ROW EXECUTE FUNCTION public.ability_lock_follow_sequence();