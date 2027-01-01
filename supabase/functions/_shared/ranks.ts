// The one rank ladder. F to S, then the operator's bonus ranks up to X. Levels keep counting past X.
export const RANK_LADDER = [
  { rank: "F", level: 1 }, { rank: "E", level: 20 }, { rank: "D", level: 30 }, { rank: "C", level: 40 },
  { rank: "B", level: 50 }, { rank: "A", level: 60 }, { rank: "S", level: 70 }, { rank: "S+", level: 75 },
  { rank: "SS", level: 80 }, { rank: "SS+", level: 85 }, { rank: "SSS", level: 90 }, { rank: "SSS+", level: 95 },
  { rank: "X", level: 100 },
] as const;

export type Rank = (typeof RANK_LADDER)[number]["rank"];

export const rankForLevel = (level: number): Rank =>
  [...RANK_LADDER].reverse().find((r) => level >= r.level)?.rank ?? "F";
