// The story: one chapter per rank, each with a boss the operator names in real life and a district that
// rises in the Oasis when it falls. Past X it never ends: a new Ascension chapter every ten levels.
import { RANK_LADDER, type Rank } from "../../supabase/functions/_shared/ranks";
import { ABILITIES } from "../../supabase/functions/_shared/ascension";

const STORY: Record<Rank, { title: string; boss: string; district: string; line: string }> = {
  F: { title: "Spark", boss: "The Still Hour", district: "Ember Yard", line: "Start before you feel ready." },
  E: { title: "Footing", boss: "The Drift", district: "Stone Steps", line: "Show up when nothing pushes you." },
  D: { title: "Discipline", boss: "The Snooze King", district: "Iron Row", line: "Keep the promise you made yourself." },
  C: { title: "Momentum", boss: "The Half-Finished", district: "Runner's Mile", line: "Close what you opened." },
  B: { title: "Proving", boss: "The Doubter", district: "Proving Grounds", line: "Do the hard one where it can be seen." },
  A: { title: "Command", boss: "The Scatter", district: "War Quarter", line: "Choose one campaign and win it." },
  S: { title: "Ascendant", boss: "The Ceiling", district: "High Terrace", line: "Beat your own best." },
  "S+": { title: "Unbound", boss: "The Old Self", district: "Open Gate", line: "Leave behind what no longer fits." },
  SS: { title: "Vanguard", boss: "The Long Night", district: "Vanguard Wall", line: "Lead when it is inconvenient." },
  "SS+": { title: "Warlord", boss: "The Siege", district: "Banner Hall", line: "Hold the line for a whole season." },
  SSS: { title: "Mythic", boss: "The Impossible Ask", district: "Myth Spire", line: "Build what others only describe." },
  "SSS+": { title: "Eclipse", boss: "The Black Sun", district: "Eclipse Court", line: "Give it to someone else." },
  X: { title: "The Sovereign", boss: "The Unwritten", district: "Sovereign Throne", line: "There is no map past here. Draw it." },
};

export interface Chapter {
  id: string; rank: Rank; level: number; title: string; line: string; boss: string; district: string;
  difficulty: "Hard" | "Extreme" | "Impossible"; xp: number; cp: number; abilities: string[];
}

const stakes = (level: number) =>
  level >= 60 ? { difficulty: "Impossible" as const, xp: 700, cp: 250 }
    : level >= 40 ? { difficulty: "Extreme" as const, xp: 450, cp: 150 }
      : { difficulty: "Hard" as const, xp: 220, cp: 80 };

const base: Chapter[] = RANK_LADDER.map((r, i) => {
  const next = RANK_LADDER[i + 1]?.level ?? r.level + 10;
  return {
    id: r.rank, rank: r.rank, level: r.level, ...STORY[r.rank], ...stakes(r.level),
    abilities: ABILITIES.filter((a) => a.you >= r.level && a.you < next).map((a) => `${a.name} (also needs MAVIS level ${a.mavis})`),
  };
});

/** Every chapter up to one past where the operator stands. */
export function chapters(level: number): Chapter[] {
  const more: Chapter[] = [];
  for (let n = 1; 100 + (n - 1) * 10 <= level; n++) {
    const at = 100 + n * 10;
    more.push({
      id: `X${n}`, rank: "X", level: at, title: `Ascension ${n}`, line: "Your own goals are the map now.",
      boss: `Ascension ${n}`, district: `Ascension Spire ${n}`, ...stakes(at), abilities: [],
    });
  }
  return [...base, ...more];
}

export const currentChapter = (level: number) => [...chapters(level)].reverse().find((c) => level >= c.level) ?? base[0];
export const nextChapter = (level: number) => chapters(level).find((c) => c.level > level) ?? null;

export const bossTitle = (c: Chapter, challenge: string) => `Boss: ${c.boss} - ${challenge.trim().slice(0, 80)}`;

export interface BossQuest { id: string; title: string; status: string }
/** The chapter's boss fight: beaten wins over open; a failed one can be fought again. */
export function bossFor(c: Chapter, quests: BossQuest[]) {
  const mine = quests.filter((q) => q.title.startsWith(`Boss: ${c.boss} - `));
  return mine.find((q) => q.status === "completed") ?? mine.find((q) => q.status === "active") ?? null;
}
