// The quests worth one tap today: System dailies first, then anything due soonest, then other dailies.
export interface ListQuest { id: string; title: string; status: string; type: string; category?: string | null; deadline?: string | null; xp_reward: number }

export function todaysQuests<Q extends ListQuest>(quests: Q[], now: Date, max = 5): Q[] {
  const soon = now.getTime() + 48 * 3_600_000;
  const rank = (q: Q) =>
    q.category === "System Daily" ? 0
      : q.deadline && new Date(q.deadline).getTime() <= soon ? 1
        : q.type === "daily" ? 2 : 3;
  const due = (q: Q) => (q.deadline ? new Date(q.deadline).getTime() : Number.MAX_SAFE_INTEGER);
  // Bosses are fought from the Story, where the win is claimed on purpose.
  return quests.filter((q) => q.status === "active" && q.category !== "Boss")
    .sort((a, b) => rank(a) - rank(b) || due(a) - due(b)).slice(0, max);
}
