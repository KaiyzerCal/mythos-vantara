// The autonomy ladder for what MAVIS does outside the app. Three rungs, set per action and overridable by you:
//   auto    - MAVIS does it and tells you afterwards
//   queue   - MAVIS prepares it and it is ready to run when you tap Execute
//   approve - MAVIS only asks; nothing happens until you approve it
// Anything not listed here defaults to approve, so a new kind of outward action is never silent by accident.
// Overrides live in mavis_autonomy_config (one row per action type); this file holds the defaults and the rules.

export type Tier = "auto" | "queue" | "approve";
export const TIERS: readonly Tier[] = ["auto", "queue", "approve"];

export const DEFAULT_TIERS: Record<string, Tier> = {
  create_task: "auto",         // internal task, no outside effect
  create_note: "auto",         // note, no outside effect
  update_memory: "auto",       // memory write, no outside effect
  create_google_task: "queue", // a new Google Task: low risk, logged
  create_drive_file: "queue",  // a new Drive file: low risk, logged
  draft_email: "approve",      // sends email
  schedule_event: "approve",   // changes your calendar
  update_drive_file: "approve",// edits existing documents
  update_sheet: "approve",     // edits spreadsheet data
  post_social: "approve",      // public post
  avatar_social_post: "approve", // public avatar video posted to your channels
  make_call: "approve",        // phone call
  airtable_create_record: "auto",   // adds a row to your own base
  airtable_update_record: "queue",  // overwrites fields in your own base
  airtable_enrich_record: "queue",  // overwrites fields from outside data
  airtable_delete_record: "approve",// removes a row for good
};

/** Actions whose effects leave the app and reach other people or public places. Shown with a warning when set to auto. */
export const OUTWARD_ACTIONS: ReadonlySet<string> = new Set(["draft_email", "schedule_event", "update_drive_file", "update_sheet", "post_social", "avatar_social_post", "make_call"]);

export const ACTION_LABELS: Record<string, string> = {
  create_task: "Add an internal task", create_note: "Save a note", update_memory: "Write to MAVIS memory",
  create_google_task: "Add a Google Task", create_drive_file: "Create a Drive file",
  draft_email: "Send an email", schedule_event: "Change your calendar", update_drive_file: "Edit a Drive document",
  update_sheet: "Edit a spreadsheet", post_social: "Post to social media", avatar_social_post: "Publish an avatar video", make_call: "Place a phone call",
  airtable_create_record: "Add an Airtable record", airtable_update_record: "Change an Airtable record", airtable_enrich_record: "Fill in an Airtable record", airtable_delete_record: "Delete an Airtable record",
};

export const isTier = (v: unknown): v is Tier => typeof v === "string" && (TIERS as readonly string[]).includes(v);

/** Your override if you set a valid one, else the default, else approve. */
export function resolveTier(actionType: string, override?: unknown): Tier {
  if (isTier(override)) return override;
  return DEFAULT_TIERS[actionType] ?? "approve";
}

/**
 * Whether a public avatar post needs your approval, given your saved overrides. A specific avatar_social_post setting wins,
 * then the general post_social one, then the default (approve). Only an explicit "auto" lets it publish unasked.
 */
export function avatarPostNeedsApproval(overrides: Array<{ action_type: string; tier: string }>): boolean {
  const pick = (t: string) => overrides.find((o) => o.action_type === t)?.tier;
  return resolveTier("avatar_social_post", pick("avatar_social_post") ?? pick("post_social")) !== "auto";
}

const AIRTABLE_WRITES: Record<string, string> = { create_record: "airtable_create_record", update_record: "airtable_update_record", enrich_record: "airtable_enrich_record", delete_record: "airtable_delete_record" };

/** The tiered action name for an Airtable tool call, or null when it only reads. */
export function airtableWriteType(action: unknown): string | null {
  return AIRTABLE_WRITES[String(action ?? "")] ?? null;
}

/** Approvals in a row before MAVIS may offer to stop asking. */
export const TRUST_STREAK = 5;
export interface TrustRow { action_type: string; status: string; created_at: string }

/** The record for each kind of action, newest decisions first. Only things that never leave the app can earn "auto". */
export function trustRecord(rows: TrustRow[], overrides: Array<{ action_type: string; tier: string }> = []) {
  const byType = new Map<string, TrustRow[]>();
  for (const r of [...rows].sort((a, b) => b.created_at.localeCompare(a.created_at))) {
    if (!["approved", "executed", "rejected", "failed"].includes(r.status)) continue;
    byType.set(r.action_type, [...(byType.get(r.action_type) ?? []), r]);
  }
  return [...byType].map(([type, list]) => {
    const good = (r: TrustRow) => r.status === "approved" || r.status === "executed";
    const firstBad = list.findIndex((r) => !good(r));
    const streak = firstBad < 0 ? list.length : firstBad;
    const tier = resolveTier(type, overrides.find((o) => o.action_type === type)?.tier);
    const earnable = type in DEFAULT_TIERS && !OUTWARD_ACTIONS.has(type) && type !== "airtable_delete_record";
    return { type, yes: list.filter(good).length, no: list.filter((r) => !good(r)).length, streak, tier, earnable,
      offer: earnable && tier !== "auto" && streak >= TRUST_STREAK };
  }).sort((a, b) => b.yes + b.no - (a.yes + a.no));
}
