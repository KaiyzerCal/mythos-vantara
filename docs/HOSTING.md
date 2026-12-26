# Hosting policy for generated sites

This covers sites and pages Vantara generates for others. The Vantara app itself stays on Lovable.

| Host | Use it for |
|---|---|
| **Cloudflare Pages** (default) | Static websites, microsites, landing pages |
| Vercel (exception) | Projects that really need Next.js server features |
| Railway (exception) | Long-running servers and Docker |

Netlify is retired (2026-12-25). Do not add new Netlify deploys.

Embeddable widgets are not deployed to any of these: they are files in the backend's `widgets` storage bucket.

## How it is wired

- A website from the Website Builder gets its own Pages project (`mavis-<title>-<id>`). An account holds 100.
- A quick deploy from MAVIS (`mavis-code-deploy`) goes into one shared project (`vantara-sites`) at
  `/<name>/`, with versions at `/<name>/v<time>/`. The newest three versions are kept. Links inside these
  pages must be relative. Run one quick deploy at a time.
- Until both Cloudflare secrets exist, deploys fail with a message naming them. There is no fallback host.

## Setup checklist

1. Cloudflare: create an API token with **Account > Cloudflare Pages > Edit** only. Copy the Account ID.
2. Backend (Lovable > Cloud > Secrets): add `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`.
   Optional: `CLOUDFLARE_MICROSITE_PROJECT`.
   Nothing goes in git, CI or the browser.
3. Merge, deploy the functions `mavis-deploy` and `mavis-code-deploy`, publish the app.
4. Test: ask MAVIS to quick-deploy a one-line page called `hosting-test`. Open the address it returns
   (`https://vantara-sites.pages.dev/hosting-test/`). Deploy a second page under another name and check
   both still load.
5. Test: in the Website Builder, choose Cloudflare and deploy a site. Check every page and link.
6. Custom domain, per site: Cloudflare > Workers & Pages > project > Custom domains > add the domain.
   If the domain's DNS is elsewhere, add the CNAME Cloudflare shows. Lower the DNS TTL first, switch,
   confirm HTTPS, and only then delete the old site.

## Left on Netlify

- Sites already deployed there stay up until moved. Redeploy each on Cloudflare before removing it.
- The Netlify project connected to this GitHub repository builds a preview for each pull request. It is set in
  Netlify, not in this repo; stop it there (Project configuration > Build & deploy > Stop builds).
- The `mavis-netlify` function was removed from this repo. Its last deployed copy stays until deleted in the backend.

## Known gap

`website_projects` in the live database lacks `deploy_provider`, `deploy_url` and `deploy_project_id`
(migration `20260610000001_website_deploy_providers.sql` was never applied), so the Website Builder cannot
save which project it deployed to. The address is kept in `preview_url`, and the project name is rebuilt
from the title, so renaming a site makes a new project until the migration is applied.

## Later

Cloudflare now points new static projects to Workers Static Assets. Pages still works and is what this uses.
