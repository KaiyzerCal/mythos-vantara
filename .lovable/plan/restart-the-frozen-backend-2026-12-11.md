# Restart the frozen backend

## Steps
1. Restart the backend. It takes a few minutes and the app is unavailable during it.
2. Wait until the status shows healthy again.
3. Run a simple test query, then check that sign-in reaches the database.
4. Report what I saw before and after. Compute size, code and schema stay as they are.

## Technical details
- supabase--restart, then poll supabase--cloud_status until ACTIVE_HEALTHY.
- Verify with `select 1` and the auth→database probe; read db_health afterward if available.
- This is the fourth freeze, and the Dec 4 DiskIO budget alert still stands. Moving to Mini is the long-term fix, but you turned it down earlier, so this plan doesn't include it.
