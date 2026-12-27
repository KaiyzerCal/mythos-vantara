// Takes a day's sleep and training from the operator's phone (an iPhone Shortcut, say). Public, because a phone
// automation has no login: it proves itself with a personal key from the API Keys page that has the "health" permission.
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.4";
import { healthEntry } from "../_shared/healthEntry.ts";

const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

serve(async (req) => {
  if (req.method !== "POST") return reply({ error: "POST only" }, 405);
  const key = req.headers.get("x-mavis-api-key") ?? "";
  if (!key.startsWith("mk_live_")) return reply({ error: "Unauthorized" }, 401);

  const url = Deno.env.get("SUPABASE_URL")!, serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const sb = createClient(url, serviceKey);
  const hash = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key))))
    .map((b) => b.toString(16).padStart(2, "0")).join("");
  const { data: row } = await sb.from("mavis_api_keys").select("id, user_id, permissions").eq("key_hash", hash).eq("is_active", true).maybeSingle();
  const operators = ["TELEGRAM_OPERATOR_USER_ID", "MAVIS_OPERATOR_MAIN_ID", "MAVIS_EXTRA_OPERATOR_IDS"]
    .flatMap((name) => (Deno.env.get(name) ?? "").split(",")).map((id) => id.trim()).filter(Boolean);
  if (!row || !operators.includes(row.user_id) || !(row.permissions ?? []).includes("health")) return reply({ error: "Unauthorized" }, 401);

  const entry = healthEntry(await req.json().catch(() => ({})), new Date());
  if (!entry) return reply({ error: "Send at least one of sleep_hours, workout_minutes, resting_hr, hrv, steps." }, 400);
  const { data: old } = await sb.from("health_metrics").select("raw_data").eq("user_id", row.user_id).eq("date", entry.date).eq("source", "phone").maybeSingle();
  const { error } = await sb.from("health_metrics").upsert(
    { ...entry, user_id: row.user_id, source: "phone", raw_data: { ...(old?.raw_data ?? {}), ...entry.raw_data } },
    { onConflict: "user_id,date,source" },
  );
  if (error) return reply({ error: error.message }, 500);
  await sb.from("mavis_api_keys").update({ last_used_at: new Date().toISOString() }).eq("id", row.id);

  const paid = await fetch(`${url}/functions/v1/mavis-actions`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${serviceKey}` },
    body: JSON.stringify({ userId: row.user_id, actions: [{ type: "claim_health_xp", params: { date: entry.date } }] }),
  }).then((r) => r.json()).catch(() => null);
  return reply({ saved: entry.date, xp_paid: paid?.results?.[0]?.data?.xp_paid ?? 0 });
});
