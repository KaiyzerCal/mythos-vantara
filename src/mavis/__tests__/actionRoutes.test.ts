import { readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { needsTap, routeAction } from "../../../supabase/functions/_shared/actionRoutes";

describe("action routes", () => {
  it("point at functions that exist", () => {
    const real = new Set(readdirSync("supabase/functions"));
    const types = ["get_plans", "get_quest_chains", "get_signal_configs", "spotify_play", "polymarket_search", "arxiv_search", "slack_message",
      "send_sms", "send_telegram", "send_notification", "get_weather", "get_market_data", "hn_digest", "deep_research", "website_qa",
      "youtube_ingest", "security_scanner", "video_narrator", "instagram_trends", "orchestrator", "send_email",
      ..."airtable beehiiv calendar calendly comic critic crm discord exa firecrawl flashcard gmb google heygen instagram linear memory notion reddit reflection sec sentry sheets shopify slack spotify story twilio twitter vercel vision youtube".split(" ").map((a) => `${a}_agent`)];
    for (const type of types) expect(real, type).toContain(routeAction(type, {}, "u")?.fn);
  });

  it("asks before anything leaves the app and not for reading", () => {
    expect(needsTap("slack_agent", { action: "send_message" })).toBe(true);
    expect(needsTap("slack_agent", { action: "list_channels" })).toBe(false);
    expect(needsTap("send_sms")).toBe(true);
    expect(needsTap("composio_action", { tool_slug: "GMAIL_SEND_EMAIL" })).toBe(true);
    expect(needsTap("composio_action", { tool_slug: "GMAIL_FETCH_EMAILS" })).toBe(false);
    expect(needsTap("get_weather")).toBe(false);
  });
});
