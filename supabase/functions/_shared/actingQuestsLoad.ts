// Reads what planActing needs: the skills tree, which acting quests are open and when each sequence last had one, and the
// operator's focus limbs. Read-only.
import { ACTING_CATEGORY, type ActingPlanInput } from "./actingQuests.ts";
import { FOCUS_NOTE_TITLE, readFocus } from "./focusLimbs.ts";

// deno-lint-ignore no-explicit-any
type Sb = any;
const PREFIX = "Act the role: ";

export async function loadActingPlanInput(sb: Sb, userId: string): Promise<Omit<ActingPlanInput, "limit" | "pathways" | "sequences">> {
  // deno-lint-ignore no-explicit-any
  const rows: any[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await sb.from("skills").select("id, name, description, category, tier, proficiency, unlocked, parent_skill_id, is_sovereign_trunk")
      .eq("user_id", userId).order("id").range(from, from + 999);
    if (error) throw error;
    rows.push(...(data ?? []));
    if (!data || data.length < 1000) break;
  }
  const { data: quests } = await sb.from("quests").select("title, status, created_at").eq("user_id", userId).eq("category", ACTING_CATEGORY).order("created_at", { ascending: false }).limit(1000);
  const openTitles = new Set<string>();
  const lastActedAt = new Map<string, number>();
  for (const q of (quests ?? []) as Array<{ title: string; status: string; created_at: string }>) {
    if (q.status === "active" || q.status === "locked") openTitles.add(q.title);
    if (q.title.startsWith(PREFIX)) {
      const name = q.title.slice(PREFIX.length);
      const at = new Date(q.created_at).getTime();
      if (Number.isFinite(at) && at > (lastActedAt.get(name) ?? 0)) lastActedAt.set(name, at);
    }
  }
  const { data: note } = await sb.from("mavis_notes").select("content").eq("user_id", userId).eq("title", FOCUS_NOTE_TITLE).maybeSingle();
  return { rows, openTitles, lastActedAt, focus: readFocus(note?.content)?.pathways ?? [] };
}
