# Restore app data and stop the repeating freeze

## What's happening now
The backend is frozen again (third time): sign-in can't reach the database, and health numbers are unavailable. A disk read/write budget warning fired on Dec 4 (48% left), the same pattern as last week.

## Steps
1. Restart the backend, then confirm a simple query and sign-in work and the dashboard loads data.
2. Clean out old scheduled-job run history (about 346 MB of the 604 MB database), keeping only the last 3 days. This is data-only, no code or schema change.
3. Add a daily scheduled cleanup so that history never grows back (runs once a day).
4. Move the database from Tiny to Mini for a bigger disk read/write budget (costs more per hour; you approve it in a card). Skip this if you'd rather try steps 2–3 alone first.

## Technical details
- Cleanup: `DELETE FROM cron.job_run_details WHERE end_time < now() - interval '3 days'`, then `VACUUM` the table.
- Daily job: `cron.schedule('purge-cron-history', '0 4 * * *', <same delete>)`.
- No app code, migrations or rollbacks.
