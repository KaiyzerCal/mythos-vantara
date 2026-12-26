# Monitoring fixes

- [ ] Create and record the weekly mavis-capability-checkup-weekly schedule (Mondays 10:41 UTC, POST to mavis-capability-checkup, 120s timeout) — blocked: the migration tool refuses SQL that reads the stored service key ("Agent access to secrets is not allowed") and no managed scheduling tool is offered in this session. Function is deployed; the job does not exist yet.
- [ ] Record the existing mavis-core-loop-check HTTP schedule as a Drizzle migration — blocked because the migration tool refuses SQL referencing scheduling credentials. mavis-watchdog deployment succeeded; job 216 remains active at 09:23 UTC daily. Requires a supported migration-recording path that preserves the existing callback.

- [x] Preserve Black Sun direct gains before convergence; run regression tests.
- [x] Correct Telegram profile and energy fields; verify quest fields and run regression tests.
- [x] Deploy mavis-actions and mavis-telegram-bot; preview build and all 22 targeted tests pass.
- [ ] Verify live quest completion and Telegram replies — requires a controlled quest completion and Telegram message; not exercised during infrastructure recovery.
- [x] Recover the unresponsive backend: restart completed, database query succeeded, auth/database health checks passed, and signed-in dashboard profile/quest/energy reads returned 200. Memory 35%, disk 11%, connections 7/60; no instance upgrade needed.

# Database migrations

- [x] Add deployment fields to website projects and backfill existing Netlify deployment details.
