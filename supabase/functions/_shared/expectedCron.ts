// The scheduled jobs that must exist in the database. Jobs created straight in SQL are not recorded in the migration
// history (Lovable will not record ones that read the vault key), so a rebuilt or restored database would silently lose
// them. The daily core-loop check compares this list to the live jobs and alerts on anything missing.
// When you add or retire a job, change this list in the same pull request.

export const EXPECTED_CRON_JOBS: readonly string[] = [
  "cron-history-prune",
  "decay-idle-limbs",
  "mavis-action-processor",
  "mavis-ai-usage-prune",
  "mavis-ambient-monitor",
  "mavis-autonomous-engine",
  "mavis-calendar-sync-30m",
  "mavis-capability-checkup-weekly",
  "mavis-causal-engine-weekly",
  "mavis-compound-learning-weekly",
  "mavis-consolidate",
  "mavis-core-loop-check",
  "mavis-council-heartbeat-12h",
  "mavis-council-individual-daily",
  "mavis-daily-notes",
  "mavis-data-retention",
  "mavis-dream-nightly",
  "mavis-embed-backfill-5m",
  "mavis-emotion-sweep-15m",
  "mavis-fun-beat-2h",
  "mavis-fun-boss-daily",
  "mavis-fun-chapter-weekly",
  "mavis-fun-status-6h",
  "mavis-gmail-sync",
  "mavis-goal-loop",
  "mavis-goal-review",
  "mavis-heartbeat",
  "mavis-hn-daily",
  "mavis-karma-decay-weekly",
  "mavis-log-prune-daily",
  "mavis-market-radar-daily",
  "mavis-meeting-brief",
  "mavis-meeting-prep-check",
  "mavis-morning-brief",
  "mavis-narrative-engine",
  "mavis-opportunity-scanner",
  "mavis-outcome-tracker-daily",
  "mavis-pattern-insights",
  "mavis-performance-science-daily",
  "mavis-periodic-review",
  "mavis-plan-executor-10m",
  "mavis-post-meeting",
  "mavis-predictive-engine",
  "mavis-profile-updater-daily",
  "mavis-quest-nudge-evening",
  "mavis-quest-nudge-morning",
  "mavis-relationship-intel",
  "mavis-self-evolve-weekly",
  "mavis-self-improve-weekly",
  "mavis-signal-watcher",
  "mavis-skill-neglect-weekly",
  "mavis-system-quests-daily",
  "mavis-backup-export-nightly",
  "mavis-smoke-rolling-10m",
  "mavis-so-curator",
  "mavis-so-scheduler",
  "mavis-tacit-prune",
  "mavis-trigger-engine",
  "mavis-watchdog-6h",
  "mavis-weekly-eval",
  "mavis-world-model",
  "system-health-snapshot",
];

/** Jobs in the expected list that are not live, and live jobs nobody has listed. Pure; unit tested. */
export function compareCronJobs(live: string[], expected: readonly string[] = EXPECTED_CRON_JOBS) {
  const liveSet = new Set(live);
  const want = new Set(expected);
  return {
    missing: expected.filter((n) => !liveSet.has(n)).sort(),
    untracked: live.filter((n) => !want.has(n)).sort(),
  };
}
