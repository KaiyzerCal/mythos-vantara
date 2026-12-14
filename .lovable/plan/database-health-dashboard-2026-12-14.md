# Database health dashboard

## Goal
A "System Health" page that shows the warning signs before the database freezes, so you can act (restart, clean up, or resize) before the app stops loading.

## What the page shows
- **Disk read/write budget**: last known percentage, shown green above 50%, amber 25–50%, red below 25%, with when it was last measured.
- **Job history size**: size and row count of the scheduled-job history, plus age of the oldest entry (should stay under about 3 days because of the daily cleanup).
- **Database size** and **connections in use** out of the limit.
- **Scheduled jobs**: how many are active, and how many runs failed in the last 24 hours.
- A small 14-day trend line for each number.
- A red banner at the top of the dashboard when any reading crosses its warning level.

## Important limit
The disk read/write budget is a hosting-level number. The app itself cannot read it from inside the database. Step 1 checks this. If it is confirmed, the page shows the budget only when it is recorded from outside the app, for example when you ask me to check backend health, and labels it with its date. The other readings come directly from the database and update live.

## Who can see it
Only your admin account. Other users never see the page or its data.

## Technical details
1. Verify whether any database view exposes the IO budget; if none, store it in a `system_health_readings` table written only by server code or by me.
2. Add a security-definer function `get_system_health()`, admin-only via `has_role`, returning `pg_database_size`, `pg_total_relation_size('cron.job_run_details')`, row count and oldest `start_time`, `pg_stat_activity` count, active `cron.job` count and failed runs in 24h.
3. A cron job every 6 hours saves a snapshot into `system_health_readings` for trends; it prunes snapshots older than 30 days. All DDL sets `lock_timeout = '3s'` and `statement_timeout = '60s'`, uses no references to `auth.users`, and is re-runnable.
4. New page `src/pages/SystemHealthPage.tsx`, route and nav entry for admins, refreshing every 5 minutes, styled in the existing dark cyberpunk theme.
5. Banner on `Dashboard.tsx` when a threshold is crossed.

## Optional ideas
- Telegram alert to you when job history passes 100 MB or connections pass 80%.
