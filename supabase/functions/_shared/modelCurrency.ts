// Compares our model list (_shared/modelRegistry.ts) with what a provider says it offers, so a retired model shows up in the
// weekly checkup before it breaks a call, and newer models are surfaced for a person to review. Pure: no network here.
import { MODELS, type ModelProvider } from "./modelRegistry.ts";

export interface Missing { role: string; model: string; preferred: boolean }
export interface Currency { missing: Missing[]; newer: string[]; total: number }

const FAMILY: Record<ModelProvider, RegExp> = { claude: /^claude-/, openai: /^(gpt-|o\d)/, gemini: /^gemini-/, grok: /^grok-/ };
// Variants that are not general chat models, or that are dated snapshots, so the "newer" hint stays readable.
const NOISE = /(preview|audio|tts|image|embed|realtime|transcribe|search|vision|instruct|live|thinking|-\d{4}-\d{2}-\d{2}|-\d{8})/;

export function compareToRegistry(provider: ModelProvider, offered: string[]): Currency {
  const have = new Set(offered.map((m) => m.replace(/^models\//, "")));
  const roles = MODELS[provider] as Record<string, readonly string[]>;
  const missing: Missing[] = [];
  for (const [role, list] of Object.entries(roles)) {
    list.forEach((model, i) => { if (!have.has(model)) missing.push({ role, model, preferred: i === 0 }); });
  }
  const known = new Set(Object.values(roles).flat());
  const newer = [...have].filter((m) => FAMILY[provider].test(m) && !known.has(m) && !NOISE.test(m)).sort().reverse().slice(0, 8);
  return { missing, newer, total: have.size };
}
