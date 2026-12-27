// The long how-to blocks for occasional abilities are only sent when the recent conversation is about them.
// Otherwise a short line keeps MAVIS aware the ability and its action names exist.
const PLAYBOOKS: Array<{ start: string; end: string; about: RegExp }> = [
  {
    start: "SOCIAL CONTENT PIPELINE",
    end: "INTELLIGENCE — semantic search",
    about: /post|social|content|instagram|tiktok|linkedin|twitter|tweet|thread|facebook|youtube|caption|reel|sheet|publish|schedul|newsletter|audience|brand|market/i,
  },
  {
    start: "VIDEO NARRATION —",
    end: "PERSISTENT PLANS —",
    about: /video|avatar|heygen|higgsfield|clip|narrat|voiceover|voice over|instagram|trend|website|web ?page|\bsite\b|photo|cinematic|lip.?sync|clone|reel|film|animat/i,
  },
  { start: "CHILDREN'S STORY —", end: "IMAGES / VIDEO GENERATION:", about: /story|stories|bedtime|caliyah|\bkids?\b|child/i },
  {
    start: "VISION & GESTURE SYSTEM",
    end: "LOCAL AI INFERENCE",
    about: /vision|gesture|camera|biometric|vitals|ruview|\bpose\b|presence|stress|heart|breath|\bhrv\b|sleep|fall det/i,
  },
  { start: "STOCK ANALYSIS ENGINE", end: "PROMPT VAULT —", about: /stock|ticker|\bshares?\b|invest|trad(e|ing)|portfolio|market|earnings|crypto|\$[a-z]{1,5}\b/i },
  { start: "BEYONDER PATHWAYS —", end: "INVENTORY:", about: /pathway|sequence|beyonder|limb|potion|digest/i },
  { start: "NEWSLETTER —", end: "GOOGLE SHEETS —", about: /newsletter|beehiiv|webhook|linear|vercel|sentry|deploy|issue|ticket|subscriber/i },
  { start: "GOOGLE SHEETS —", end: "VIDEO NARRATION", about: /sheet|spreadsheet|gmail|e-?mail|inbox|\bcrm\b|\blead|follow.?up|client|drive|calendar/i },
  { start: "AUTONOMY CONTROLS —", end: "TIME TRACKING:", about: /autonom|permission|event|route|secur|\bscan|vulnerab|website|\bsite\b/i },
  { start: "SPOTIFY MUSIC CONTROL", end: "WORKFLOWS & AUTOMATION", about: /spotify|music|song|play|track|album|playlist/i },
  { start: "WORKFLOWS & AUTOMATION", end: "DEEP RESEARCH —", about: /workflow|automat|pipeline|recurr|schedul|every (day|week|morning|night)|whenever|trigger|zapier|n8n|webhook/i },
  {
    start: "SELF-REFLECTION —",
    end: "VISION & GESTURE SYSTEM",
    about: /reflect|pattern|strateg|advis|crew|product|meeting|transcri|computer|screen|avatar|document|\bpdf\b|attach|predict|odds|polymarket|news|hacker|\brss\b|\bseo\b|design|teach|tutor|learn|fine.?tun|customer|agent/i,
  },
  { start: "INTERNET AGENT —", end: "STOCK ANALYSIS ENGINE", about: /reddit|github|youtube|search|research|look up|voice|world|news|geopolit|internet|online/i },
  { start: "PROMPT VAULT —", end: "YOUTUBE VIDEOS:", about: /prompt/i },
  { start: "BACKGROUND SYSTEMS —", end: "MEMORY GOVERNANCE", about: /heartbeat|background|overnight|\ba2a\b|\bmcp\b|identity|evaluat|signal|watch|alert|notif|are you (running|doing)|consolidat|self.?improv/i },
];

export function trimPlaybooks(prompt: string, recentText: string): string {
  let out = prompt;
  for (const { start, end, about } of PLAYBOOKS) {
    if (about.test(recentText)) continue;
    const from = out.indexOf(`\n${start}`);
    const to = from < 0 ? -1 : out.indexOf(`\n${end}`, from + 1);
    if (to < 0) continue; // headings changed: send the prompt as it is
    const block = out.slice(from, to);
    const actions = [...new Set([...block.matchAll(/"type":"([a-z0-9_]+)"/g)].map((m) => m[1]))];
    out = `${out.slice(0, from)}\n${start.replace(/\s*[—:]$/, "")}: available${actions.length ? ` (actions: ${actions.join(", ")})` : ""}. The full instructions load when the conversation mentions it; if they are not here, ask the operator to name it rather than guessing parameters.\n${out.slice(to)}`;
  }
  return out;
}
