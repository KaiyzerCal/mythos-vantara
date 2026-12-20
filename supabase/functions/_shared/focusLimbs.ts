// Focus limbs: the two or three Beyonder limb pathways the operator chooses to push for a stretch. Kept as a note so no schema
// change is needed. Limb pathways take one or two hits each when quests are spread over all of them, so naming a few and
// linking quests to them concentrates the points. MAVIS prefers them when a quest could honestly train one.
export const FOCUS_NOTE_TITLE = "MAVIS Focus Limbs";
export const FOCUS_MIN = 2;
export const FOCUS_MAX = 3;

export interface FocusState { pathways: string[]; set_on: string }

export function readFocus(content: string | null | undefined): FocusState | null {
  const m = (content ?? "").match(/```json\n([\s\S]*?)\n```/);
  if (!m) return null;
  try {
    const j = JSON.parse(m[1]);
    const pathways = Array.isArray(j.pathways) ? j.pathways.filter((x: unknown) => typeof x === "string" && x.trim()) : [];
    return pathways.length ? { pathways, set_on: String(j.set_on ?? "") } : null;
  } catch { return null; }
}

export function renderFocus(f: FocusState): string {
  return `# ${FOCUS_NOTE_TITLE}\n\nLimb pathways to concentrate on right now (set ${f.set_on}): ${f.pathways.join(", ")}.\n\n\`\`\`json\n${JSON.stringify(f)}\n\`\`\``;
}

/** Normalises a requested list: trims, drops blanks and repeats, and enforces two or three names. Throws a plain message otherwise. */
export function cleanFocusRequest(input: unknown): string[] {
  const raw = Array.isArray(input) ? input : [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const x of raw) {
    const name = String(x ?? "").trim();
    const key = name.toLowerCase().replace(/[_\s]+/g, " ");
    if (name && !seen.has(key)) { seen.add(key); out.push(name); }
  }
  if (out.length < FOCUS_MIN || out.length > FOCUS_MAX) throw new Error(`Pick ${FOCUS_MIN} or ${FOCUS_MAX} limb pathways, not ${out.length}.`);
  return out;
}
