// Painted pictures for the Oasis: what to draw for each thing in the city, and how to lift it off its backdrop.
export const ART_BUCKET = "mavis-assets";
export const artFolder = (userId: string) => `oasis/${userId}`;

/** How each building of the city looks. Keys match BUILDINGS in src/lib/world.ts. */
export const BUILDING_LOOKS: Record<string, string> = {
  core: "a towering violet crystal citadel with a crown of spires and floating rings, the mind of the city",
  quests: "an amber guild hall with tall banners, a great arched door and a glowing quest board",
  skills: "a blue mage academy with slender spires, orbiting runes and a practice courtyard",
  memory: "an indigo archive rotunda full of floating luminous books and memory orbs",
  journal: "a rose coloured scriptorium with a huge open tome and quill above the roof",
  vault: "a silver domed vault with a massive round locked door",
  council: "a crimson domed council chamber ringed with stone pillars",
  armory: "a steel armory forge with weapon racks, shields and banners",
  allies: "a warm orange tavern with lanterns, wooden beams and a smoking chimney",
  gates: "a giant cyan portal gate of carved stone with swirling energy inside",
  health: "an emerald healing spring with a glass dome, waterfalls and lush plants",
  goals: "a red war room bastion with a glowing map table on its roof terrace",
  studio: "a pink broadcast tower with antennae, hologram screens and a studio deck",
  forge: "an orange workshop forge with cranes, gears and sparks",
  personas: "a purple quarter of small elegant townhouses joined by glowing bridges",
  uplink: "a golden satellite uplink spire with dishes and light beams into the sky",
};

const BACKDROP = "Isolated on a perfectly flat solid pure black background that fills the whole frame. No text, no letters, no logos, no watermark, no frame.";
export const buildingPrompt = (look: string) =>
  `Detailed painted isometric game art of one single structure: ${look}. Glowing neon edges and lit windows, ornate fantasy-futurist architecture, sitting on a small round stone platform, the whole structure visible and centered. ${BACKDROP}`;
/** Residents are drawn from what they do, never from their name, so no one comes out as a film or comic character. */
export const residentPrompt = (role: string, color: string) =>
  `Full-body painted character art for a fantasy-futurist game: an original adult character whose part in the city is ${role}. Fully clothed, standing relaxed, facing the viewer, whole body from head to feet, glowing accents in colour ${color}. A completely original design that does not resemble any existing film, comic, anime or game character or any real person. ${BACKDROP}`;

/**
 * Clears the flat backdrop by spreading inward from the picture's border, so dark parts inside the
 * subject are kept. Edits the RGBA pixels in place and returns the box that still holds something.
 */
export function cutOut(px: Uint8Array | Uint8ClampedArray, w: number, h: number, near = 42, soft = 80): { x: number; y: number; w: number; h: number } | null {
  const corners = [0, w - 1, (h - 1) * w, h * w - 1];
  const bg = [0, 1, 2].map((c) => corners.reduce((sum, p) => sum + px[p * 4 + c], 0) / 4);
  const gap = (p: number) => Math.max(Math.abs(px[p * 4] - bg[0]), Math.abs(px[p * 4 + 1] - bg[1]), Math.abs(px[p * 4 + 2] - bg[2]));
  const seen = new Uint8Array(w * h);
  const queue = new Int32Array(w * h);
  let head = 0, tail = 0;
  const visit = (p: number) => {
    if (seen[p]) return;
    seen[p] = 1;
    const d = gap(p);
    if (d <= near) { px[p * 4 + 3] = 0; queue[tail++] = p; }
    else if (d < soft) px[p * 4 + 3] = Math.round((px[p * 4 + 3] * (d - near)) / (soft - near)); // the rim fades
  };
  for (let x = 0; x < w; x++) { visit(x); visit((h - 1) * w + x); }
  for (let y = 0; y < h; y++) { visit(y * w); visit(y * w + w - 1); }
  while (head < tail) {
    const p = queue[head++], x = p % w;
    if (x > 0) visit(p - 1);
    if (x < w - 1) visit(p + 1);
    if (p >= w) visit(p - w);
    if (p < w * (h - 1)) visit(p + w);
  }
  let left = w, top = h, right = -1, bottom = -1;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (px[(y * w + x) * 4 + 3] < 24) continue;
    if (x < left) left = x;
    if (x > right) right = x;
    if (y < top) top = y;
    if (y > bottom) bottom = y;
  }
  return right < 0 ? null : { x: left, y: top, w: right - left + 1, h: bottom - top + 1 };
}
