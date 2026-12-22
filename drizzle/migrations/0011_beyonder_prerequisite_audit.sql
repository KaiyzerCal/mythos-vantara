SET lock_timeout = '3s';
SET statement_timeout = '60s';

CREATE OR REPLACE FUNCTION public.mavis_beyonder_audit()
 RETURNS TABLE(pathway text, problem text)
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path = public
AS $function$
  WITH roots AS (SELECT id, name FROM skills WHERE category = 'Beyonder' AND parent_skill_id IS NULL),
  seqs AS (
    SELECT s.parent_skill_id AS rid, count(*) AS n, count(DISTINCT s.tier) AS dt, min(s.tier) AS mn, max(s.tier) AS mx
    FROM skills s WHERE s.parent_skill_id IN (SELECT id FROM roots) GROUP BY 1),
  abil AS (
    SELECT s.parent_skill_id AS rid, count(*) AS n
    FROM skills a JOIN skills s ON a.parent_skill_id = s.id WHERE s.parent_skill_id IN (SELECT id FROM roots) GROUP BY 1)
  SELECT r.name, 'expected 10 sequences, has ' || coalesce(q.n, 0) FROM roots r LEFT JOIN seqs q ON q.rid = r.id WHERE coalesce(q.n, 0) <> 10
  UNION ALL
  SELECT r.name, 'sequence levels are not 1..10 once each' FROM roots r JOIN seqs q ON q.rid = r.id WHERE q.n = 10 AND (q.dt <> 10 OR q.mn <> 1 OR q.mx <> 10)
  UNION ALL
  SELECT r.name,
    CASE WHEN r.name = 'Black Sun'
      THEN 'expected 30 or 31 abilities, has ' || coalesce(a.n, 0)
      ELSE 'expected 30 abilities, has ' || coalesce(a.n, 0)
    END
  FROM roots r JOIN seqs q ON q.rid = r.id LEFT JOIN abil a ON a.rid = r.id
  WHERE q.n = 10
    AND coalesce(a.n, 0) NOT IN (30, CASE WHEN r.name = 'Black Sun' THEN 31 ELSE 30 END)
  UNION ALL
  SELECT r.name,
    'sequence ' || s.name || ' (tier ' || s.tier || ') has no prerequisite, so mastering the one before it cannot unlock it'
  FROM roots r
  JOIN skills s ON s.parent_skill_id = r.id
  WHERE s.tier > 1
    AND (s.prerequisites IS NULL OR cardinality(s.prerequisites) = 0)
$function$;

REVOKE ALL ON FUNCTION public.mavis_beyonder_audit() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mavis_beyonder_audit() TO service_role;