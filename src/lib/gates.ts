import { RANK_LADDER, type Rank } from "../../supabase/functions/_shared/ranks";

/** Gate ranks. XP stays within what each difficulty is allowed to pay. */
export const GATE_RANKS = [
  { rank: "E", difficulty: "Easy", xp: 40, cp: 10 },
  { rank: "D", difficulty: "Normal", xp: 100, cp: 20 },
  { rank: "C", difficulty: "Hard", xp: 220, cp: 40 },
  { rank: "B", difficulty: "Extreme", xp: 450, cp: 80 },
  { rank: "A", difficulty: "Impossible", xp: 700, cp: 150 },
] as const;

export const GATE_HOURS = 24;

export const shadowGrade = (difficulty: string | null | undefined): string =>
  GATE_RANKS.find((g) => g.difficulty === difficulty)?.rank ?? "D";

/** What a shadow is called: the quest's title without the "Boss:" or "C-Rank Gate:" in front. */
export const shadowName = (title: string): string => title.replace(/^(Boss|[A-S]-Rank Gate):\s*/i, "");

const ORDER: Rank[] = RANK_LADDER.map((r) => r.rank);
export const isRankUp = (from: string | null, to: string | null | undefined): boolean =>
  !!from && !!to && ORDER.indexOf(to as Rank) > ORDER.indexOf(from as Rank) && ORDER.indexOf(from as Rank) >= 0;
