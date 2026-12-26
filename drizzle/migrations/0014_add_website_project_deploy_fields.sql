SET lock_timeout = '3s';
SET statement_timeout = '60s';

ALTER TABLE public.website_projects
  ADD COLUMN IF NOT EXISTS deploy_provider text,
  ADD COLUMN IF NOT EXISTS deploy_url text,
  ADD COLUMN IF NOT EXISTS deploy_project_id text;

UPDATE public.website_projects
SET deploy_provider = 'netlify', deploy_url = netlify_site_url, deploy_project_id = netlify_site_id
WHERE netlify_site_url IS NOT NULL AND deploy_url IS NULL;