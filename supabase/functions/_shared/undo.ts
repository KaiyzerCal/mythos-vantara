// Keeps what an edit is about to overwrite, so "undo" can put it back. Deletes are already logged by a database
// trigger into the same table; an edit is marked with __edit and holds only the fields that changed.
export async function keepForUndo(sb: any, userId: string, table: string, id: string, updates: Record<string, unknown>) {
  try {
    const { data } = await sb.from(table).select("*").eq("id", id).eq("user_id", userId).maybeSingle();
    if (!data) return;
    const before = Object.fromEntries(Object.keys(updates).filter((k) => k !== "updated_at" && k !== "embedding" && k in data).map((k) => [k, data[k]]));
    if (!Object.keys(before).length) return;
    const name = data.name ?? data.title ?? data.display_name ?? data.objective ?? data.type ?? id;
    await sb.from("action_undo_log").insert({ user_id: userId, table_name: table, row_data: { __edit: before, row_id: id, name } });
  } catch (e) {
    console.warn("[undo] could not keep a copy:", e); // the edit itself still happens
  }
}
