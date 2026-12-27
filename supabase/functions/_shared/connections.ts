// What the Connections page shows: every outside service, whether it works, and the one thing that fixes it.
export type State = "ok" | "fix" | "setup" | "saved";
export interface Connection {
  id: string; name: string; group: string; state: State; detail: string;
  /** Composio app to sign in to from the page. */
  connect?: string;
  link?: { url: string; label: string };
  steps?: string;
}

export const LOVABLE_SECRETS = "https://lovable.dev/projects/6ec06b14-9242-48d0-8241-2a2f8a075e7f";

export const COMPOSIO_APPS: Array<[string, string]> = [
  ["gmail", "Gmail"], ["googlecalendar", "Google Calendar"], ["googledrive", "Google Drive"], ["googledocs", "Google Docs"],
  ["googlesheets", "Google Sheets"], ["googletasks", "Google Tasks"], ["notion", "Notion"], ["airtable", "Airtable (sign-in)"],
];

export function composioConnections(active: Set<string>, lapsed: string[]): Connection[] {
  return COMPOSIO_APPS.map(([kit, name]) => {
    const state: State = active.has(kit) ? "ok" : lapsed.includes(kit) ? "fix" : "setup";
    return {
      id: kit, name, group: "Sign-ins", state, connect: kit,
      detail: state === "ok" ? "Connected" : state === "fix" ? "The sign-in expired" : "Not connected",
    };
  });
}

/** Services that need a key saved in Lovable. All names in `keys` must be present. */
export const KEYED: Array<{ id: string; name: string; group: string; keys: string[]; url: string; does: string }> = [
  { id: "twilio", name: "Twilio texting", group: "Messaging", keys: ["TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN", "TWILIO_FROM_NUMBER"], url: "https://console.twilio.com", does: "Texts and WhatsApp" },
  { id: "vapi", name: "Phone calls (Vapi)", group: "Messaging", keys: ["VAPI_API_KEY", "VAPI_PHONE_NUMBER_ID"], url: "https://dashboard.vapi.ai", does: "Calls placed by MAVIS" },
  { id: "resend", name: "Email sending (Resend)", group: "Messaging", keys: ["RESEND_API_KEY"], url: "https://resend.com/api-keys", does: "Emails from MAVIS" },
  { id: "slack", name: "Slack", group: "Messaging", keys: ["SLACK_BOT_TOKEN"], url: "https://api.slack.com/apps", does: "Slack messages" },
  { id: "discord", name: "Discord", group: "Messaging", keys: ["DISCORD_BOT_TOKEN"], url: "https://discord.com/developers/applications", does: "Discord messages" },
  { id: "heygen", name: "HeyGen", group: "Media", keys: ["HEYGEN_API_KEY"], url: "https://app.heygen.com/settings?nav=API", does: "Avatar videos" },
  { id: "elevenlabs", name: "ElevenLabs", group: "Media", keys: ["ELEVENLABS_API_KEY"], url: "https://elevenlabs.io/app/settings/api-keys", does: "Voice" },
  { id: "fal", name: "FAL", group: "Media", keys: ["FAL_AI_API_KEY"], url: "https://fal.ai/dashboard/keys", does: "Image and video generation" },
  { id: "linkedin", name: "LinkedIn posting", group: "Social", keys: ["LINKEDIN_NORA_ACCESS_TOKEN"], url: "https://www.linkedin.com/developers/apps", does: "Posts as Nora" },
  { id: "instagram", name: "Instagram posting", group: "Social", keys: ["INSTAGRAM_NORA_ACCESS_TOKEN", "INSTAGRAM_NORA_USER_ID"], url: "https://developers.facebook.com/apps", does: "Posts as Nora" },
  { id: "tiktok", name: "TikTok posting", group: "Social", keys: ["TIKTOK_NORA_ACCESS_TOKEN", "TIKTOK_NORA_OPEN_ID"], url: "https://developers.tiktok.com/apps", does: "Posts as Nora" },
  { id: "twitter", name: "X / Twitter posting", group: "Social", keys: ["TWITTER_API_KEY", "TWITTER_API_SECRET", "TWITTER_NORA_ACCESS_TOKEN", "TWITTER_NORA_ACCESS_SECRET"], url: "https://developer.x.com/en/portal/dashboard", does: "Posts as Nora" },
  { id: "stripe", name: "Stripe", group: "Business", keys: ["STRIPE_SECRET_KEY"], url: "https://dashboard.stripe.com/apikeys", does: "Payments and revenue" },
  { id: "gumroad", name: "Gumroad", group: "Business", keys: ["GUMROAD_ACCESS_TOKEN"], url: "https://gumroad.com/settings/advanced", does: "Digital products" },
  { id: "tavily", name: "Web research (Tavily)", group: "Core", keys: ["TAVILY_API_KEY"], url: "https://app.tavily.com", does: "Web search" },
  { id: "e2b", name: "Code sandbox (E2B)", group: "Core", keys: ["E2B_API_KEY"], url: "https://e2b.dev/dashboard", does: "Runs code and terminal commands" },
  { id: "browser", name: "PDF browser server", group: "Core", keys: ["BROWSER_URL"], url: LOVABLE_SECRETS, does: "Makes PDFs; needs a small server hosted first" },
];

export function keyedConnections(has: (name: string) => boolean): Connection[] {
  return KEYED.map(({ id, name, group, keys, url, does }) => {
    const missing = keys.filter((k) => !has(k));
    return {
      id, name, group,
      state: missing.length ? "setup" as const : "saved" as const,
      detail: missing.length ? `${does}. Not set up.` : `${does}. Key saved, not tested.`,
      ...(missing.length ? {
        link: { url, label: "Get the key" },
        steps: `Add ${missing.join(", ")} in Lovable under Cloud, Secrets. Don't paste keys into chat.`,
      } : {}),
    };
  });
}
