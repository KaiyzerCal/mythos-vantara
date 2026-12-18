// What to do today, in one glance: the System's daily quests with time left, what is due soon or overdue, a ritual waiting,
// limbs about to start decaying, your streak and the single next step. Pure, so every rule is tested; the home page and
// MAVIS can both use it.
import { neglectedSkills, type CoverageSkill, type CoverageQuest } from "./skillCoverage.ts";
import { currentStreak } from "./playerState.ts";
import { COMMITMENT_CATEGORY } from "./commitments.ts";

/** An idle limb sequence starts decaying after this many days (see decay_idle_limbs in the database). */
export const DECAY_IDLE_DAYS = 21;
const WATCH_FROM_DAYS = 14;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

export interface TodayQuest { id: string; title: string; status: string; category?: string | null; deadline?: string | null; xp_reward?: number | null; linked_skill_ids?: string[] | null }
export interface TodaySkill extends CoverageSkill { is_sovereign_trunk?: boolean | null }
export interface TodayInput { quests: TodayQuest[]; skills: TodaySkill[]; completionDays: string[]; today: string; now?: number }

const hoursLeft = (deadline: string, now: number) => Math.round((Date.parse(deadline) - now) / HOUR);

export function buildToday(i: TodayInput) {
  const now = i.now ?? Date.now();
  const open = i.quests.filter((q) => q.status === "active");
  const dated = open.filter((q) => q.deadline && !Number.isNaN(Date.parse(q.deadline)));
  const commitments = dated.filter((q) => q.category === COMMITMENT_CATEGORY)
    .map((q) => ({ id: q.id, title: q.title.replace(/^Commitment:\s*/, ""), hours_left: hoursLeft(q.deadline as string, now) }))
    .filter((c) => c.hours_left <= 72).sort((a, b) => a.hours_left - b.hours_left);
  const dailies = dated.filter((q) => q.category === "System Daily" && Date.parse(q.deadline as string) >= now)
    .map((q) => ({ id: q.id, title: q.title, hours_left: hoursLeft(q.deadline as string, now), xp: q.xp_reward ?? 0 }))
    .sort((a, b) => a.hours_left - b.hours_left);
  const due_soon = dated.filter((q) => q.category !== "System Daily" && q.category !== COMMITMENT_CATEGORY && Date.parse(q.deadline as string) >= now && Date.parse(q.deadline as string) - now <= 2 * DAY)
    .map((q) => ({ id: q.id, title: q.title, hours_left: hoursLeft(q.deadline as string, now) })).sort((a, b) => a.hours_left - b.hours_left);
  const overdue = dated.filter((q) => Date.parse(q.deadline as string) < now && q.category !== COMMITMENT_CATEGORY);
  const rituals = open.filter((q) => q.category === "Ascension Ritual").map((q) => ({ id: q.id, title: q.title }));

  // Limbs: unlocked Beyonder sequences whose pathway is not the Black Sun trunk, holding progress, idle long enough to matter.
  const byId = new Map(i.skills.map((s) => [s.id, s]));
  const decay_watch = i.skills.flatMap((s) => {
    if (s.category !== "Beyonder" || !s.parent_skill_id || !s.unlocked || Number(s.proficiency ?? 0) <= 0 || !s.last_trained_at) return [];
    const root = byId.get(s.parent_skill_id);
    if (!root || root.parent_skill_id || root.is_sovereign_trunk) return []; // must be a sequence of a limb pathway
    const idle = Math.floor((now - Date.parse(s.last_trained_at)) / DAY);
    if (idle < WATCH_FROM_DAYS) return [];
    return [{ name: s.name, pathway: root.name, proficiency: Number(s.proficiency ?? 0), days_idle: idle, days_until_decay: Math.max(0, DECAY_IDLE_DAYS - idle) }];
  }).sort((a, b) => a.days_until_decay - b.days_until_decay || b.proficiency - a.proficiency);

  const neglected = neglectedSkills(i.skills as CoverageSkill[], i.quests as CoverageQuest[], { now, idleDays: 21 });
  const streak = currentStreak(i.completionDays, i.today);

  let next: string;
  if (commitments.some((c) => c.hours_left < 0)) { const c = commitments.filter((x) => x.hours_left < 0)[0]; next = `You promised: ${c.title}. It is past due. Keep it with a new date, renegotiate, or drop it.`; }
  else if (rituals.length) next = `Complete the ${rituals[0].title} to open your next sequence.`;
  else if (overdue.length) next = `${overdue.length} quest${overdue.length > 1 ? "s are" : " is"} past ${overdue.length > 1 ? "their" : "its"} deadline. Finish or drop ${overdue.length > 1 ? "them" : "it"}.`;
  else if (commitments.length) next = `Commitment due in ${commitments[0].hours_left}h: ${commitments[0].title}.`;
  else if (dailies.length) next = `Do today's System quest: ${dailies[0].title} (${dailies[0].hours_left}h left).`;
  else if (due_soon.length) next = `${due_soon[0].title} is due in ${due_soon[0].hours_left}h.`;
  else if (decay_watch.length) next = decay_watch[0].days_until_decay === 0 ? `${decay_watch[0].name} has started to decay. Train ${decay_watch[0].pathway} today.` : `Train ${decay_watch[0].pathway} within ${decay_watch[0].days_until_decay} days or ${decay_watch[0].name} starts to decay.`;
  else if (neglected.length) next = `Train a neglected skill: ${neglected[0].name}.`;
  else next = "You are clear. Pick the next quest.";

  return { commitments, dailies, due_soon, overdue: overdue.length, rituals, decay_watch: decay_watch.slice(0, 5), streak, neglected_count: neglected.length, neglected_top: neglected.slice(0, 3).map((s) => s.name), next };
}
