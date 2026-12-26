import { operatorServe } from "../_shared/guard.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.4";
import { resolveAuthedUid } from "../_shared/auth.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

async function refreshGoogleToken(config: any, adminSb: any, uid: string, provider: string): Promise<string> {
  if (config.expires_at && config.expires_at > Date.now() / 1000 + 300) return config.access_token;
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: config.client_id,
      client_secret: config.client_secret,
      refresh_token: config.refresh_token,
      grant_type: "refresh_token",
    }),
  });
  const data = await res.json();
  if (!data.access_token) throw new Error("Token refresh failed: " + JSON.stringify(data));
  const newConfig = {
    ...config,
    access_token: data.access_token,
    expires_at: Math.floor(Date.now() / 1000) + (data.expires_in ?? 3600),
  };
  await adminSb.from("mavis_user_integrations").update({ config: newConfig }).eq("user_id", uid).eq("provider", provider);
  return data.access_token;
}

const serve = operatorServe();
serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const adminSb = createClient(supabaseUrl, serviceRoleKey);

    // Auth → uid (real user JWT, or trusted internal caller via service-role key)
    const uid = await resolveAuthedUid(req, adminSb);
    if (!uid) return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" } });

    const body = req.method === "POST" ? await req.json().catch(() => ({})) : {};
    const direction: "pull" | "push" | "sync" = body.direction ?? "sync";

    // Get google_tasks OAuth config
    const { data: integration } = await adminSb
      .from("mavis_user_integrations")
      .select("config")
      .eq("user_id", uid)
      .eq("provider", "google_tasks")
      .single();

    if (!integration?.config) {
      return new Response(
        JSON.stringify({ error: "Google Tasks not connected. Add OAuth credentials in Integrations." }),
        { headers: { ...corsHeaders, "Content-Type": "application/json" } },
      );
    }

    const config = integration.config;
    const token = await refreshGoogleToken(config, adminSb, uid, "google_tasks");

    // Get task list — use first list ID
    const listsRes = await fetch(
      "https://www.googleapis.com/tasks/v1/users/@me/lists?maxResults=10",
      { headers: { Authorization: `Bearer ${token}` } },
    );
    const listsData = await listsRes.json();
    const listId = listsData.items?.[0]?.id;

    if (!listId) {
      return new Response(
        JSON.stringify({ error: "No Google Task lists found." }),
        { headers: { ...corsHeaders, "Content-Type": "application/json" } },
      );
    }

    let pullCount = 0;
    let pushCount = 0;

    // PULL: Google Tasks → MAVIS
    if (direction === "pull" || direction === "sync") {
      const gtRes = await fetch(
        `https://www.googleapis.com/tasks/v1/lists/${listId}/tasks?showCompleted=false&maxResults=50`,
        { headers: { Authorization: `Bearer ${token}` } },
      );
      const gtData = await gtRes.json();
      // tasks has no Google id column, so the two lists are matched by title.
      const { data: mine } = await adminSb.from("tasks").select("title").eq("user_id", uid);
      const known = new Set((mine ?? []).map((t: any) => t.title));
      for (const gt of gtData.items ?? []) {
        if (!gt.title || known.has(gt.title)) continue;
        const { error } = await adminSb.from("tasks").insert({ user_id: uid, title: gt.title, status: "active", type: "task" });
        if (!error) pullCount++;
      }
    }

    // PUSH: MAVIS → Google Tasks
    if (direction === "push" || direction === "sync") {
      const listRes = await fetch(`https://www.googleapis.com/tasks/v1/lists/${listId}/tasks?showCompleted=true&showHidden=true&maxResults=100`,
        { headers: { Authorization: `Bearer ${token}` } });
      const there = new Set(((await listRes.json()).items ?? []).map((t: any) => t.title));
      const { data: mavisTasks } = await adminSb
        .from("tasks")
        .select("title")
        .eq("user_id", uid)
        .eq("status", "active")
        .limit(100);

      for (const t of mavisTasks ?? []) {
        if (there.has(t.title)) continue;
        const res = await fetch(
          `https://www.googleapis.com/tasks/v1/lists/${listId}/tasks`,
          {
            method: "POST",
            headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
            body: JSON.stringify({ title: t.title, status: "needsAction" }),
          },
        );
        if (res.ok) pushCount++;
      }
    }

    return new Response(
      JSON.stringify({ pull: pullCount, push: pushCount }),
      { headers: { ...corsHeaders, "Content-Type": "application/json" } },
    );
  } catch (err) {
    return new Response(
      JSON.stringify({ error: String(err) }),
      { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } },
    );
  }
});
