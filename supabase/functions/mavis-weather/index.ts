import { operatorServe } from "../_shared/guard.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.4";
import { isServiceRoleCaller, resolveOperatorUid } from "../_shared/auth.ts";
import { getWeather } from "../_shared/weather.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

const serve = operatorServe();
serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  if (!isServiceRoleCaller(req)) {
    return new Response(JSON.stringify({ error: "Unauthorized" }), {
      status: 401,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const adminSb = createClient(supabaseUrl, serviceRoleKey);

    const uid = resolveOperatorUid(req);
    if (!uid) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // Parse body
    let body: { location?: string } = {};
    try {
      body = await req.json();
    } catch (_) { /* no body */ }

    // Read location: check mavis_user_integrations first
    let location = body.location ?? "New York,US";
    const { data: integration } = await adminSb
      .from("mavis_user_integrations")
      .select("config")
      .eq("user_id", uid)
      .eq("provider", "weather")
      .single();
    if (integration?.config?.location) {
      location = integration.config.location;
    }

    const { current, forecast } = await getWeather(location);

    // Upsert into mavis_notes (one note per day, updated)
    await adminSb.from("mavis_notes").upsert({
      user_id: uid,
      title: `Weather — ${new Date().toISOString().slice(0, 10)}`,
      content: `${current.location}: ${current.temp}°F, ${current.description}. Humidity ${current.humidity}%. Wind ${current.wind_mph}mph. Forecast: ${forecast.map((f: any) => `${f.time} ${f.temp}°F ${f.description}`).join(", ")}`,
      tags: ["weather", "intel", "auto"],
      properties: {
        source: "open-meteo",
        current,
        forecast,
        updated_at: new Date().toISOString(),
      },
    }, { onConflict: "user_id,title" });

    return new Response(JSON.stringify({ current, forecast }), {
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (err) {
    return new Response(JSON.stringify({ error: String(err) }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
