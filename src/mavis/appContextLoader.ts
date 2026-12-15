import { supabase as _supabase } from "@/integrations/supabase/client";
import { rebuildIndexFromSnapshot } from "@/mavis/localEmbeddings";
const supabase = _supabase as any;

export interface AppContextSnapshot {
  profile: Record<string, unknown> | null;
  quests: unknown[];
  tasks: unknown[];
  skills: unknown[];
  rankings: unknown[];
  transformations: unknown[];
  journalEntries: unknown[];
  vaultEntries: unknown[];
  councilMembers: unknown[];
  inventory: unknown[];
  storeItems: unknown[];
  energySystems: unknown[];
  bpmSessions: unknown[];
  allies: unknown[];
  pendingApprovals: unknown[];
  personas: unknown[];
  loadedAt: string;
}

// The Supabase/PostgREST gateway on this project hard-caps every response at
// 1000 rows server-side (confirmed via a direct REST call: content-range:
// 0-999/1204) regardless of client request shape. With no .order()/.limit()
// here at all, a table that grows past 1000 rows — skills did, via the
// Beyonder tree — silently loses whatever the gateway didn't return, in an
// unspecified order, and MAVIS answers questions about the missing rows by
// making something up instead of saying it doesn't know. Page through in
// 1000-row chunks so every row actually reaches the prompt.
const GATEWAY_PAGE_SIZE = 1000;

// These tables carry a 1,536-number `embedding` per row (~19 KB as JSON) that no prompt or screen reads. With `select *`
// the skills read alone moved ~27 MB, and quests, journal and vault another ~11 MB, on every chat and voice start.
const NO_EMBEDDING_COLUMNS: Record<string, string> = {
  quests: "id,user_id,title,description,type,status,difficulty,xp_reward,codex_points_reward,progress_current,progress_target,real_world_mapping,category,deadline,loot_rewards,linked_skill_ids,created_at,updated_at,buff_effects,debuff_effects,parent_quest_id,consequence_quest_id,difficulty_rating,is_consequence,parent_task_id,current_state,ideal_state,effort_tier,phase,completion_criteria,decisions_log,last_reviewed_at,criteria_done",
  skills: "id,user_id,name,description,category,energy_type,tier,unlocked,cost,proficiency,prerequisites,created_at,updated_at,parent_skill_id,is_sovereign_trunk,body_mapping,last_trained_at,peak_proficiency",
  journal_entries: "id,user_id,title,content,tags,category,importance,mood,xp_earned,created_at,updated_at,emotion_scores,emotion_tagged,dominant_emotion",
  vault_entries: "id,user_id,title,content,category,importance,attachments,created_at,updated_at",
};

async function safeQuery(table: string, userId: string, cols = NO_EMBEDDING_COLUMNS[table] ?? "*"): Promise<unknown[]> {
  const ALLOWED = new Set(["quests","tasks","skills","rankings_profiles","transformations","journal_entries","vault_entries","councils","inventory","store_items","energy_systems","bpm_sessions","allies","personas","mavis_tasks","approvals","mavis_action_queue"]);
  if (!ALLOWED.has(table)) { console.warn(`[AppContext] Blocked query to unknown table: ${table}`); return []; }
  try {
    const rows: unknown[] = [];
    let offset = 0;
    for (;;) {
      const { data, error } = await supabase
        .from(table as any)
        .select(cols)
        .eq("user_id", userId)
        .order("id") // a stable order, or pages can repeat or skip rows
        .range(offset, offset + GATEWAY_PAGE_SIZE - 1);
      if (error) {
        console.warn(`[AppContext] ${table}:`, error.message);
        break;
      }
      if (data) rows.push(...data);
      if (!data || data.length < GATEWAY_PAGE_SIZE) break; // short page — no more rows
      offset += GATEWAY_PAGE_SIZE;
    }
    return rows;
  } catch {
    return [];
  }
}

async function safeProfile(userId: string): Promise<Record<string, unknown> | null> {
  try {
    const { data, error } = await supabase
      .from("profiles")
      .select("*")
      .eq("id", userId)
      .single();
    if (error) return null;
    return data as Record<string, unknown>;
  } catch {
    return null;
  }
}

// ── 60-second in-memory cache ─────────────────────────────────────────────────
// Avoids reloading 16 Supabase tables on every message in the same session.
// Invalidated on successful MAVIS actions via invalidateAppContext().
const _cache = new Map<string, { snapshot: AppContextSnapshot; ts: number }>();
const CACHE_TTL_MS = 60_000;

export function invalidateAppContext(userId: string): void {
  _cache.delete(userId);
}

/** Fetches ALL user data in parallel from Supabase (cached 60s). */
export async function loadFullAppContext(userId: string): Promise<AppContextSnapshot> {
  const cached = _cache.get(userId);
  if (cached && Date.now() - cached.ts < CACHE_TTL_MS) return cached.snapshot;

  const [
    profile,
    quests,
    tasks,
    skills,
    rankings,
    transformations,
    journalEntries,
    vaultEntries,
    councilMembers,
    inventory,
    storeItems,
    energySystems,
    bpmSessions,
    allies,
    pendingApprovals,
    personas,
  ] = await Promise.all([
    safeProfile(userId),
    safeQuery("quests", userId),
    safeQuery("tasks", userId),

    safeQuery("skills", userId),
    safeQuery("rankings_profiles", userId),
    safeQuery("transformations", userId),
    safeQuery("journal_entries", userId),
    safeQuery("vault_entries", userId),
    safeQuery("councils", userId),
    safeQuery("inventory", userId),
    safeQuery("store_items", userId),
    safeQuery("energy_systems", userId),
    safeQuery("bpm_sessions", userId),
    safeQuery("allies", userId),
    (async () => {
      try {
        const { data } = await supabase
          .from("mavis_action_queue")
          .select("id, action_type, draft_content, created_at, status")
          .eq("user_id", userId)
          .eq("status", "pending");
        return data ?? [];
      } catch { return []; }
    })(),
    safeQuery("personas", userId),
  ]);

  const snapshot: AppContextSnapshot = {
    profile,
    quests,
    tasks,
    skills,
    rankings,
    transformations,
    journalEntries,
    vaultEntries,
    councilMembers,
    inventory,
    storeItems,
    energySystems,
    bpmSessions,
    allies,
    pendingApprovals,
    personas,
    loadedAt: new Date().toISOString(),
  };

  _cache.set(userId, { snapshot, ts: Date.now() });

  // Rebuild BM25 index for offline/local search
  rebuildIndexFromSnapshot(snapshot).catch(() => {});

  return snapshot;
}
