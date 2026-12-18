import { describe, it, expect } from "vitest";
import { buildToday, DECAY_IDLE_DAYS, type TodaySkill } from "../../../supabase/functions/_shared/todayWindow";

const NOW = Date.parse("2026-12-18T15:00:00Z");
const h = (n: number) => new Date(NOW + n * 3_600_000).toISOString();
const ago = (d: number) => new Date(NOW - d * 86_400_000).toISOString();
const q = (o: Record<string, unknown>) => ({ id: String(o.title), status: "active", ...o }) as never;
const base = { skills: [] as TodaySkill[], completionDays: [] as string[], today: "2026-12-18", now: NOW };

describe("today window", () => {
  it("lists System dailies soonest first, due-soon quests within 48 hours, and counts overdue ones", () => {
    const t = buildToday({ ...base, quests: [q({ title: "B", category: "System Daily", deadline: h(9) }), q({ title: "A", category: "System Daily", deadline: h(3) }),
      q({ title: "Filing", deadline: h(30) }), q({ title: "Far", deadline: h(120) }), q({ title: "Late", deadline: h(-5) })] });
    expect(t.dailies.map((d) => d.title)).toEqual(["A", "B"]);
    expect(t.due_soon.map((d) => d.title)).toEqual(["Filing"]);
    expect(t.overdue).toBe(1);
  });
  it("watches limb sequences that are about to decay, never the Black Sun trunk", () => {
    const mk = (id: string, name: string, parent: string | null, extra: Partial<TodaySkill> = {}): TodaySkill => ({ id, name, category: "Beyonder", tier: 1, proficiency: 40, unlocked: true, parent_skill_id: parent, last_trained_at: ago(17), ...extra });
    const skills = [mk("limb", "Door", null, { proficiency: 0 }), mk("limbseq", "Apprentice", "limb"), mk("trunk", "Black Sun", null, { is_sovereign_trunk: true, proficiency: 0 }), mk("trunkseq", "Mist Weaver", "trunk"), mk("fresh", "Fresh", "limb", { last_trained_at: ago(3) })];
    const t = buildToday({ ...base, quests: [], skills });
    expect(DECAY_IDLE_DAYS).toBe(21);
    expect(t.decay_watch.map((d) => d.name)).toEqual(["Apprentice"]);
    expect(t.decay_watch[0].days_until_decay).toBe(4);
  });
  it("picks one next step in priority order", () => {
    const ritual = q({ title: "Ascension Ritual: Mist Weaver", category: "Ascension Ritual" });
    const late = q({ title: "Late", deadline: h(-5) });
    const daily = q({ title: "Train Haki", category: "System Daily", deadline: h(6) });
    expect(buildToday({ ...base, quests: [late, daily, ritual] }).next).toMatch(/^Complete the Ascension Ritual/);
    expect(buildToday({ ...base, quests: [late, daily] }).next).toMatch(/past its deadline/);
    expect(buildToday({ ...base, quests: [daily] }).next).toBe("Do today's System quest: Train Haki (6h left).");
    expect(buildToday({ ...base, quests: [] }).next).toBe("You are clear. Pick the next quest.");
  });
  it("counts the streak through yesterday and offers neglected skills last", () => {
    const skills: TodaySkill[] = [{ id: "s", name: "Haki", category: "Combat", tier: 4, proficiency: 80, unlocked: true, parent_skill_id: null, last_trained_at: ago(40) }];
    const t = buildToday({ ...base, quests: [], skills, completionDays: ["2026-12-17", "2026-12-16"] });
    expect(t.streak).toBe(2);
    expect(t.next).toBe("Train a neglected skill: Haki.");
    expect(t.neglected_top).toEqual(["Haki"]);
  });
});
