// The daily check of what MAVIS said against what is actually stored: every name it claimed to have saved is looked up.
const CLAIM = /\b(saved|created|added|recorded|logged|stored|filed)\b/i;
const NAMED = /["“]([^"“”\n]{4,80})["”]|\*\*([^*\n]{4,80})\*\*/g;

/** Names MAVIS said it saved, taken from the sentences that claim a save. */
export function claimedNames(replies: string[]): string[] {
  const names = new Set<string>();
  for (const reply of replies) {
    for (const sentence of reply.replace(/:::[\s\S]*?:::/g, " ").split(/(?<=[.!?])\s+|\n/)) {
      if (!CLAIM.test(sentence) || /\b(not|nothing|couldn't|could not|can't|failed|want me|should i|would you)\b/i.test(sentence)) continue;
      for (const m of sentence.matchAll(NAMED)) names.add((m[1] ?? m[2]).replace(/[:.,]+$/, "").trim());
    }
  }
  return [...names];
}

const PLACES: [string, string][] = [
  ["quests", "title"], ["tasks", "title"], ["skills", "name"], ["journal_entries", "title"], ["vault_entries", "title"],
  ["mavis_notes", "title"], ["mavis_goals", "objective"], ["inventory", "name"], ["calendar_events", "title"],
  ["councils", "name"], ["allies", "name"], ["rituals", "name"], ["transformations", "name"], ["store_items", "name"],
];

/** The claimed names that are in none of the places a save could have landed. A lookup that errors counts as found. */
export async function unbackedNames(sb: any, userId: string, sinceIso: string): Promise<string[]> {
  const { data } = await sb.from("chat_messages").select("content").eq("user_id", userId).eq("role", "assistant")
    .gte("created_at", sinceIso).limit(200);
  const missing: string[] = [];
  for (const name of claimedNames((data ?? []).map((m: any) => String(m.content ?? ""))).slice(0, 25)) {
    const like = `%${name.replace(/[\\%_]/g, "\\$&")}%`;
    let found = false;
    for (const [table, column] of PLACES) {
      const { data: rows, error } = await sb.from(table).select("id").eq("user_id", userId).ilike(column, like).limit(1);
      if (error || rows?.length) { found = true; break; }
    }
    if (!found) missing.push(name);
  }
  return missing;
}
