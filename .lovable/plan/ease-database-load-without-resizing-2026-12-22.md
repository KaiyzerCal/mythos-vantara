# Ease database load without resizing

## Goal
Lower the steady read/write load so the Tiny instance stops draining its disk read/write budget, as an alternative (or companion) to moving to Mini.

## What the checks showed (19:33-19:40 UTC, Dec 22)
- The database is healthy now: memory 48%, disk 7%, 15 of 60 connections, 0 failed scheduled runs since 15:00 UTC.
- The last alert was a disk read/write budget alert at 11:45 UTC (43%). Current budget and CPU cannot be read by any tool.
- In the five hours since the restart, several tables were read in full many times instead of through an index:
  - `mavis_memory` (38 MB): 114 full reads
  - `skills` (14 MB): 107 full reads
  - `quests`: 164, `journal_entries`: 143, `vault_entries`: 99, `mavis_council_memory`: 68, `persona_memories`: 68
- `skills`, `vault_entries`, `vault_media` and `journal_entries` have no index that starts with the owner column the app filters on. `mavis_memory` has none covering `created_at`.
- 64 scheduled jobs are active. Four run every 15 minutes (about 95 runs a day each) and nine run every 30 minutes. The rolling smoke test averages 19 s per run and the action processor 10 s.

## Steps
1. Confirm the cause per query (read-only). Run query plans for the slowest queries from the report and note which ones read whole tables.
2. Add the missing indexes in one recorded migration, limited to what step 1 confirms. Expected candidates:
   - `skills (user_id)`
   - `vault_entries (user_id, created_at desc)`
   - `vault_media (user_id, created_at desc)`
   - `journal_entries (user_id, created_at desc)`
   - `mavis_memory (user_id, role, created_at desc)`
   - `mavis_council_memory` and `persona_memories`, if their plans show full reads
3. Slow down the heaviest scheduled jobs (your choice of how far; this trades freshness for load). Proposed:
   - Rolling smoke test: every 30 minutes to every 6 hours
   - Action processor, standing-order scheduler, ambient monitor, embedding backfill: every 15 minutes to every 30 minutes
   - Leave Gmail, calendar and meeting jobs as they are
4. Verify over 48 hours: full-read counts, slowest queries, the hourly recorder, scheduled-job failures and whether a new budget alert arrives. Save before and after numbers to a new report in Files.

## What this will and won't do
- It reduces disk reads, which is the resource the alerts are about.
- It may not be enough by itself: the budget at the moment of each stall was never readable, so the size of the gap is unknown. If a stall or alert returns after these changes, Mini (about 0.10 credits per active hour versus 0.08 on Tiny) is the remaining fix. Both can be done together.
- The high-load warning shows alerts from the last 2 days, so it stays up for about 2 days after the last alert even once the load drops. Dismissing it hides it until a newer alert arrives.

## Technical details
- Migration starts with `SET lock_timeout = '3s'; SET statement_timeout = '60s';`, uses `CREATE INDEX IF NOT EXISTS`, and touches no data, no `auth.users`, no foreign keys or triggers. Plain `CREATE INDEX` (not `CONCURRENTLY`); the tables are small, so each build is brief.
- Schedule changes alter only each job's schedule and leave the job commands untouched, so no vault secret is read. Recorded as a migration if the tool allows; otherwise reported as not recorded.
- No application code changes.

## Optional ideas
- Drop duplicate indexes that add write cost: `idx_insights_user` duplicates `idx_mavis_insights_user_generated`; `idx_predictions_user` is covered by the two other `mavis_predictions` indexes.
- Page the media and skills lists in the app instead of loading everything (app code change).
- Review the live-updates subscriptions; the reader ran 38,885 times in two days.
