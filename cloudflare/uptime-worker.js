// Runs on Cloudflare every 5 minutes. Two misses in a row count as down, so one slow answer is ignored.
// Bindings: STATE (KV), DB_URL, ANON_KEY (public key), ALERT_URL (the mavis-uptime function).
async function up(env) {
  try {
    const res = await fetch(`${env.DB_URL}/rest/v1/profiles?select=id&limit=1`, {
      headers: { apikey: env.ANON_KEY, Authorization: `Bearer ${env.ANON_KEY}` },
      signal: AbortSignal.timeout(15000),
    });
    return res.status < 500;
  } catch {
    return false;
  }
}

async function tell(env, state) {
  const res = await fetch(env.ALERT_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ state }),
    signal: AbortSignal.timeout(40000),
  });
  return res.ok && (await res.json()).sent === true;
}

export default {
  async scheduled(_event, env) {
    const s = JSON.parse((await env.STATE.get("s")) ?? '{"misses":0,"told":false}');
    const next = { ...s };
    if (await up(env)) {
      next.misses = 0;
      if (s.told && (await tell(env, "up"))) next.told = false;
    } else {
      next.misses = Math.min(s.misses + 1, 2);
      if (next.misses === 2 && !s.told && (await tell(env, "down"))) next.told = true;
    }
    // Written only on change: the free KV plan allows 1,000 writes a day.
    if (next.misses !== s.misses || next.told !== s.told) await env.STATE.put("s", JSON.stringify(next));
  },
};
