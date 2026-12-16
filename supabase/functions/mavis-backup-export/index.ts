// mavis-backup-export — nightly off-platform copy of the data you would hate to lose.
// The database is Lovable-managed on a small instance that has frozen three times, so the only copy of your quests, skills,
// journal and vault lives in one place. This writes each core table (no embeddings) to Google Drive as dated JSON files.
// Service-role only. Modes: { discover: true } lists Composio's Drive tools; { dry_run: true } reports sizes, writes nothing.

import { createClient } from "npm:@supabase/supabase-js@2.49.4";
import { isServiceRoleCaller } from "../_shared/auth.ts";
import { composioReady, composioRun, composioToolInfo } from "../_shared/composio.ts";

const json = (d: unknown, status = 200) => new Response(JSON.stringify(d), { status, headers: { "Content-Type": "application/json" } });

// Explicit columns: never `select *` on tables that carry embedding vectors.
const TABLES: Array<{ table: string; cols: string; filter?: string }> = [
  { table: "quests", cols: "id,user_id,title,description,type,status,difficulty,xp_reward,codex_points_reward,progress_current,progress_target,real_world_mapping,category,deadline,loot_rewards,linked_skill_ids,created_at,updated_at,buff_effects,debuff_effects,parent_quest_id,consequence_quest_id,difficulty_rating,is_consequence,parent_task_id,current_state,ideal_state,effort_tier,phase,completion_criteria,decisions_log,last_reviewed_at,criteria_done" },
  { table: "skills", cols: "id,user_id,name,description,category,energy_type,tier,unlocked,cost,proficiency,prerequisites,created_at,updated_at,parent_skill_id,is_sovereign_trunk,body_mapping,last_trained_at,peak_proficiency" },
  { table: "journal_entries", cols: "id,user_id,title,content,tags,category,importance,mood,xp_earned,created_at,updated_at,emotion_scores,emotion_tagged,dominant_emotion" },
  { table: "vault_entries", cols: "id,user_id,title,content,category,importance,attachments,created_at,updated_at" },
  { table: "mavis_notes", cols: "id,user_id,title,content,tags,aliases,properties,created_at,updated_at,last_accessed_at,access_count,source_url,last_reviewed_at,next_review_at,review_interval_days" },
  { table: "mavis_goals", cols: "id,user_id,objective,context,status,decomposed,quest_ids,created_at,updated_at,last_reviewed_at" },
  { table: "activity_log", cols: "id,user_id,event_type,description,xp_amount,created_at" },
  { table: "allies", cols: "id,user_id,name,relationship,level,specialty,affinity,avatar,notes,created_at,updated_at" },
  { table: "inventory", cols: "id,user_id,name,description,type,rarity,quantity,effect,slot,tier,stat_effects,is_equipped,obtained_at,updated_at" },
  { table: "profiles", cols: "id,created_at,inscribed_name,true_name,titles,species_lineage,aura,territory_class,arc_story,level,xp,xp_to_next_level,rank,stat_str,stat_agi,stat_vit,stat_int,stat_wis,stat_cha,stat_lck,aura_power,fatigue,current_form,display_name,operator_level,operator_xp,notification_settings,timezone,composio_enabled", filter: "id" },
];

// deno-lint-ignore no-explicit-any
async function readAll(sb: any, t: { table: string; cols: string; filter?: string }, uid: string) {
  const rows: unknown[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await sb.from(t.table).select(t.cols).eq(t.filter ?? "user_id", uid).order("id").range(from, from + 999);
    if (error) throw new Error(`${t.table}: ${error.message}`);
    rows.push(...(data ?? []));
    if (!data || data.length < 1000) break;
  }
  return rows;
}

Deno.serve(async (req) => {
  if (!isServiceRoleCaller(req)) return json({ error: "Unauthorized" }, 401);
  try {
    const body = await req.json().catch(() => ({})) as { discover?: boolean; dry_run?: boolean; slug?: string };
    if (body.discover) return json(await composioToolInfo("googledrive", body.slug));

    const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
    let uid = Deno.env.get("TELEGRAM_OPERATOR_USER_ID") ?? null;
    if (!uid) {
      const { data } = await sb.from("quests").select("user_id").order("created_at", { ascending: false }).limit(1);
      uid = (data?.[0] as { user_id: string } | undefined)?.user_id ?? null;
    }
    if (!uid) return json({ error: "no operator found" }, 500);

    const sizes: Record<string, { rows: number; bytes: number }> = {};
    const payloads: Record<string, string> = {};
    for (const t of TABLES) {
      const rows = await readAll(sb, t, uid);
      const text = JSON.stringify(rows);
      sizes[t.table] = { rows: rows.length, bytes: text.length };
      payloads[t.table] = text;
    }
    if (body.dry_run) return json({ ok: true, dry_run: true, drive_ready: await composioReady(uid, "googledrive"), sizes });
    return json({ error: "upload not implemented yet", sizes }, 501);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error("[mavis-backup-export]", msg);
    return json({ error: msg }, 500);
  }
});
