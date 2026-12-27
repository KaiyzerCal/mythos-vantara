import { classifyComposioSlug } from "./composioVerbs.ts";

// Chat actions that live in their own edge function, and the rule for which actions wait for the operator's tap.

const AGENTS = [
  "airtable", "beehiiv", "calendar", "calendly", "comic", "critic", "crm", "discord", "exa", "firecrawl", "flashcard", "gmb",
  "google", "heygen", "instagram", "linear", "memory", "notion", "reddit", "reflection", "sec", "sentry", "sheets", "shopify",
  "slack", "spotify", "story", "twilio", "twitter", "vercel", "vision", "youtube",
];

// Function proxies that take {userId, action, ...params}.
const PROXIES: Record<string, string[]> = {
  "mavis-plans": ["generate_plan", "create_plan", "get_plans", "get_plan", "update_plan", "advance_step", "update_session", "complete_plan", "delete_plan"],
  "mavis-chain-builder": ["auto_link_quest_chains", "auto_link_skill_chains", "get_quest_chains", "get_skill_chains", "create_quest_chain",
    "create_skill_chain", "update_quest_chain", "update_skill_chain", "delete_quest_chain", "delete_skill_chain", "add_quest_to_chain",
    "add_skill_to_chain", "remove_from_chain"],
  "mavis-signal-watcher": ["get_signal_configs", "upsert_signal_config", "delete_signal_config"],
};

const DIRECT: Record<string, string> = {
  get_weather: "mavis-weather", get_market_data: "mavis-market-data", hn_digest: "mavis-hn-digest", deep_research: "mavis-deep-research",
  website_qa: "mavis-website-qa", youtube_ingest: "mavis-youtube-ingest", security_scanner: "mavis-security-scanner",
  video_narrator: "mavis-video-narrator", instagram_trends: "mavis-instagram-trends", orchestrator: "mavis-orchestrator",
  send_email: "mavis-email-send",
};

// Chat action names whose function or field names differ from the action itself.
type Route = { fn: string; body: Record<string, unknown> };
type Who = { userId: string; user_id: string };
const to = (fn: string, extra: Record<string, unknown> = {}) => (p: Record<string, unknown>, who: Who): Route => ({ fn, body: { ...p, ...extra, ...who } });
const MAPPED: Record<string, (p: Record<string, unknown>, who: Who) => Route> = {
  agent_card: to("mavis-a2a", { action: "agent_card" }),
  nora_instagram: to("mavis-nora-instagram"),
  nora_linkedin: to("mavis-nora-linkedin"),
  nora_tiktok: to("mavis-nora-tiktok"),
  phone_call: to("mavis-phone-call"),
  computer_use: to("mavis-computer-use"),
  call_a2a_agent: to("mavis-a2a", { action: "call_a2a_agent" }),
  build_world_model: to("mavis-world-model"),
  create_avatar_video: to("mavis-avatar-video"),
  crew_execute: to("mavis-crew-orchestrator"),
  evaluate_conversations: to("mavis-eval", { action: "evaluate_conversations" }),
  get_eval_history: to("mavis-eval", { action: "get_eval_history" }),
  extract_document: to("mavis-doc-extract"),
  generate_pdf: (p, who) => ({ fn: "mavis-pdf-gen", body: { ...p, html: p.content_html ?? p.html, ...who } }),
  gumroad_action: to("mavis-gumroad"),
  health_protocol: to("mavis-health-protocol"),
  maps: to("mavis-maps"),
  performance_score: to("mavis-performance-science"),
  prepare_meeting: to("mavis-meeting-prep"),
  process_attachment: to("mavis-attachment-process"),
  record_outcome: to("mavis-outcome-tracker", { action: "record" }),
  repurpose_content: to("mavis-repurpose"),
  run_workflow: to("mavis-workflow-run"),
  scan_demand: to("mavis-demand-scan"),
  screenpipe_context: to("mavis-screenpipe", { action: "get_context" }),
  screenpipe_recent: to("mavis-screenpipe", { action: "recent" }),
  screenpipe_search: to("mavis-screenpipe", { action: "search" }),
  socratic_tutor: (p, who) => ({ fn: "mavis-khanmigo", body: { action: "tutor", subject: p.subject ?? "general", question: p.message ?? p.question, ...who } }),
  strategy_council: to("mavis-strategy-council"),
  transcribe_meeting: to("mavis-meeting-transcribe"),
  translate: (p, who) => ({ fn: "mavis-translate", body: { ...p, target: p.target ?? p.target_language, ...who } }),
};

/** Handled by the task executor: run as one approved task and report its result. */
export const TASK_ACTIONS = new Set([
  "email_triage", "email_smart_triage", "email_watch", "youtube_summary", "content_digest", "daily_story", "daily_comic",
  "social_content_pipeline", "review_monitor", "instagram_monitor", "reddit_opportunities", "nora_tweet", "hashtag_tweet",
  "influencer_tweet", "create_product", "webhook_dispatch",
]);

export function routeAction(type: string, params: Record<string, unknown>, userId: string): { fn: string; body: Record<string, unknown> } | null {
  const who = { userId, user_id: userId };
  if (Object.prototype.hasOwnProperty.call(MAPPED, type)) return MAPPED[type](params, who);
  for (const [fn, types] of Object.entries(PROXIES)) if (types.includes(type)) return { fn, body: { ...params, ...who, action: type } };
  if (type.startsWith("spotify_") && type !== "spotify_agent") return { fn: "mavis-spotify-control", body: { ...params, ...who, action: type.slice(8) } };
  const agent = type.endsWith("_agent") ? type.slice(0, -6) : "";
  if (AGENTS.includes(agent)) return { fn: `mavis-${agent}-agent`, body: { ...params, ...who } };
  if (type.startsWith("polymarket_")) return { fn: "mavis-polymarket", body: { ...params, ...who, action: type.slice(11) } };
  if (type === "arxiv_search") return { fn: "mavis-arxiv", body: { ...params, ...who, action: "search" } };
  if (type === "slack_message") return { fn: "mavis-slack-agent", body: { ...params, ...who, action: "send_message" } };
  if (type === "send_sms" || type === "send_whatsapp") {
    return { fn: "mavis-sms", body: { to: params.to, message: params.message, channel: type === "send_sms" ? "sms" : "whatsapp", ...who } };
  }
  if (type === "send_telegram") return { fn: "telegram-sender", body: { text: params.message ?? params.text, parse_mode: "", ...who } };
  if (type === "send_notification") return { fn: "mavis-push-notify", body: { user_id: userId, title: params.title, body: params.body } };
  return DIRECT[type] ? { fn: DIRECT[type], body: { ...params, ...who } } : null;
}

const ALWAYS_TAP = new Set([
  "deploy_page", "send_email", "send_sms", "send_whatsapp", "send_telegram", "slack_message", "phone_call", "terminal_exec",
  "computer_use", "vision_loop", "schedule_post", "webhook_dispatch", "social_content_pipeline", "review_monitor",
  "instagram_monitor", "email_watch", "daily_story", "daily_comic", "nora_tweet", "nora_instagram", "nora_linkedin",
  "nora_tiktok", "hashtag_tweet", "influencer_tweet", "call_a2a_agent", "gumroad_action", "create_product", "run_workflow",
  "create_workflow", "create_webhook", "set_autonomy", "create_avatar_video",
]);
const READ = /^(get|list|search|find|read|fetch|check|status|analy[sz]|review|batch_review|extract|recall|retrieve|discover|top|trending|answer|scrape|crawl|clean|now_playing|run_reflection|generate_story|start_session)/i;

/** True when the action sends, posts, publishes or changes something outside the app. */
export function needsTap(type: string, params: Record<string, unknown> = {}): boolean {
  const t = String(type).toLowerCase().trim();
  if (ALWAYS_TAP.has(t)) return true;
  if (t === "composio_action") return classifyComposioSlug(String(params.tool_slug ?? params.action ?? "")) !== "AUTO";
  if (t.endsWith("_agent") || t === "instagram_trends") return !READ.test(String(params.action ?? ""));
  return false;
}
