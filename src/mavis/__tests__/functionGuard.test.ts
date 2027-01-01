import { existsSync, readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { callerStatus, type CallerDeps } from "../../../supabase/functions/_shared/guardCore";

// Reachable without the operator's sign-in, on purpose: provider webhooks, embedded widgets, their own API keys.
// Adding a name here opens that function to the internet.
const PUBLIC = [
  "agent-telegram-gateway", "mavis-agent-serve", "mavis-api-gateway", "mavis-email-inbound", "mavis-form-submit",
  "mavis-gmail-webhook", "mavis-health-ingest", "mavis-gumroad-webhook", "mavis-mcp-server", "mavis-receptionist-inbound", "mavis-slack-bot",
  "mavis-stripe-webhook", "mavis-telegram-bot", "mavis-uptime", "mavis-vapi-webhook", "mavis-webhook", "mavis-widget-api",
  "mavis-widget-plugin", "mcp", "prymal-widget-loader", "stripe-widget-webhook", "telegram-webhook",
];

describe("edge function guard", () => {
  it("covers every function that is not listed as public", () => {
    const root = "supabase/functions";
    const unguarded = readdirSync(root)
      .filter((name) => !name.startsWith("_") && !PUBLIC.includes(name) && existsSync(`${root}/${name}/index.ts`))
      .filter((name) => !readFileSync(`${root}/${name}/index.ts`, "utf8").includes("const serve = operatorServe("));
    expect(unguarded).toEqual([]);
  });

  const deps: CallerDeps = {
    serviceKey: "service",
    operatorIds: ["cal"],
    userIdFor: async (t) => ({ "cal-token": "cal", "stranger-token": "someone" })[t] ?? null,
  };

  it.each([
    ["Bearer service", 200],
    ["Bearer cal-token", 200],
    ["Bearer stranger-token", 403],
    ["Bearer public-anon-key", 401],
    [null, 401],
  ])("%s -> %i", async (header, status) => {
    expect(await callerStatus(header, deps)).toBe(status);
  });

  it("lets nobody in on an empty service key or operator list", async () => {
    expect(await callerStatus("Bearer ", { ...deps, serviceKey: "" })).toBe(401);
    expect(await callerStatus("Bearer cal-token", { ...deps, operatorIds: [] })).toBe(403);
  });
});
