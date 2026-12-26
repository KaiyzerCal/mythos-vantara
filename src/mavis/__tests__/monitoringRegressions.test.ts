import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import ts from "typescript";
import * as sefirot from "../../../supabase/functions/_shared/sefirot";
import * as dwell from "../../../supabase/functions/_shared/dwell";
import { isActingQuest } from "../../../supabase/functions/_shared/actingQuests";
import { SKILL_TIER_PROMOTION, promoteSkill, abilityDividends } from "../../../supabase/functions/_shared/progression";

// Execute the real helper bodies, without evaluating Deno entrypoint setup.
function helper(path: string, name: string, deps: Record<string, unknown>) {
  const source = readFileSync(resolve(process.cwd(), path), "utf8");
  const parsed = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true);
  const fn = parsed.statements.find((node) => ts.isFunctionDeclaration(node) && node.name?.text === name);
  if (!fn) throw new Error(`Missing helper: ${name}`);
  const js = ts.transpileModule(fn.getText(parsed), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  return new Function(...Object.keys(deps), `${js}; return ${name};`)(...Object.values(deps));
}

function database(rows: Record<string, any[]>, allowed?: Record<string, string[]>) {
  const writes: Array<{ id: string; proficiency: number }> = [];
  const logs: string[] = [];
  const sb = { from(table: string) {
    let data = rows[table] ?? [];
    let update: any;
    let error: any = null;
    const q: any = {
      select(cols: string) {
        const missing = allowed?.[table] && cols.split(",").map(c => c.trim()).find(c => !allowed[table].includes(c));
        if (missing) error = new Error(`column ${table}.${missing} does not exist`);
        return q;
      },
      eq(key: string, value: unknown) { data = data.filter(row => row[key] === value); return q; },
      in(key: string, values: unknown[]) { data = data.filter(row => values.includes(row[key])); return q; },
      contains(key: string, values: unknown[]) { data = data.filter(row => Array.isArray(row[key]) && values.every(v => row[key].includes(v))); return q; },
      order() { return q; }, limit() { return q; },
      range(from: number, to: number) { data = data.slice(from, to + 1); return q; },
      update(value: any) { update = value; return q; },
      insert(value: any) { logs.push(value.description); return q; },
      maybeSingle() { return Promise.resolve({ data: error ? null : data[0], error }); },
      then(done: (result: any) => unknown) {
        if (update && !error) for (const row of data) {
          Object.assign(row, update);
          writes.push({ id: row.id, proficiency: row.proficiency });
        }
        // Database snapshots must not share mutable references with the plan.
        return Promise.resolve({ data: error ? null : structuredClone(data), error }).then(done);
      },
    };
    return q;
  } };
  return { sb, writes, logs };
}

describe("monitoring regressions", () => {
  it("gives the Black Sun half its gain on a quest that also trains a limb (40 → 43) and adds the 10% dividend (43 → 44)", async () => {
    const skills = [
      { id: "trunk", name: "Black Sun", is_sovereign_trunk: true, parent_skill_id: null },
      { id: "aux", name: "Auxiliary", parent_skill_id: null },
      { id: "tseq", name: "Trunk sequence", parent_skill_id: "trunk", proficiency: 40 },
      { id: "aseq", name: "Auxiliary sequence", parent_skill_id: "aux", proficiency: 40 },
    ].map(row => ({ tier: 1, unlocked: true, proficiency: 0, category: "Beyonder", user_id: "operator", ...row }));
    const db = database({ skills });
    const bump = helper("supabase/functions/mavis-actions/index.ts", "bumpLinkedSkillProficiency", {
      ...sefirot, ...dwell, ACTING_CATEGORY: "Acting", isActingQuest, SKILL_TIER_PROMOTION, promoteSkill, abilityDividends, DIGESTION_GATE_ENABLED: true,
      computeProficiencyGain: helper("supabase/functions/mavis-actions/index.ts", "computeProficiencyGain", {
        DIFFICULTY_MULTIPLIER: { Easy: 1, Normal: 2, Hard: 3, Extreme: 5, Impossible: 8 },
      }),
      logActivity: async (_sb: unknown, _uid: string, _type: string, text: string) => { db.logs.push(text); },
    });
    const result = await bump(db.sb, "operator", ["aseq", "tseq"], 50, "Extreme");
    expect(db.writes.filter(w => w.id === "tseq").map(w => w.proficiency)).toEqual([43, 44]);
    expect(skills.find(s => s.id === "tseq")?.proficiency).toBe(44);
    expect(result.convergence_points).toBe(1);
    expect(db.logs.some(text => text.includes("43% -> 44%"))).toBe(true);
  });

  it("says so when an Ascension Ritual opens nothing, and names what it did open", async () => {
    const make = (prereq: string[]) => [
      { id: "trunk", name: "Black Sun", is_sovereign_trunk: true, parent_skill_id: null },
      { id: "t3", name: "Mist Weaver", parent_skill_id: "trunk", tier: 3, proficiency: 100, unlocked: true },
      { id: "t4", name: "Eclipse Agent", parent_skill_id: "trunk", tier: 4, proficiency: 0, unlocked: false, prerequisites: prereq },
    ].map(row => ({ tier: 1, unlocked: true, proficiency: 0, category: "Beyonder", user_id: "operator", ...row }));
    const run = async (skills: any[]) => {
      const db = database({ skills });
      const bump = helper("supabase/functions/mavis-actions/index.ts", "bumpLinkedSkillProficiency", {
        ...sefirot, ...dwell, ACTING_CATEGORY: "Acting", isActingQuest, SKILL_TIER_PROMOTION, promoteSkill, abilityDividends, DIGESTION_GATE_ENABLED: true,
        computeProficiencyGain: () => 5,
        logActivity: async (_sb: unknown, _uid: string, _type: string, text: string) => { db.logs.push(text); },
      });
      const result = await bump(db.sb, "operator", ["t3"], 200, "Hard", { category: "Ascension Ritual", title: "Ascension Ritual: Mist Weaver" });
      return { result, db, skills };
    };
    const broken = await run(make([]));
    expect(broken.result.ritual_opened_nothing).toEqual(["Mist Weaver"]);
    expect(broken.skills.find(s => s.id === "t4")?.unlocked).toBe(false);
    expect(broken.db.logs.some(t => t.includes("no next sequence was opened"))).toBe(true);
    const fixed = await run(make(["t3"]));
    expect(fixed.result.ritual_opened).toEqual(["Eclipse Agent"]);
    expect(fixed.skills.find(s => s.id === "t4")?.unlocked).toBe(true);
    expect(fixed.result.ritual_opened_nothing).toBeUndefined();
  });

  it("holds a young trunk sequence at 99% for the minimum stay, then lets it finish", async () => {
    const DAY = 86_400_000;
    const build = (ritualDoneDaysAgo: number) => {
      const skills = [
        { id: "trunk", name: "Black Sun", is_sovereign_trunk: true, parent_skill_id: null },
        { id: "t3", name: "Mist Weaver", parent_skill_id: "trunk", tier: 3, proficiency: 100 },
        { id: "t4", name: "Eclipse Agent", parent_skill_id: "trunk", tier: 4, proficiency: 95 },
        { id: "ab1", name: "Ability One", parent_skill_id: "t4", tier: 1, proficiency: 0 },
        { id: "ab2", name: "Ability Two", parent_skill_id: "t4", tier: 1, proficiency: 20 },
      ].map(row => ({ tier: 1, unlocked: true, proficiency: 0, category: "Beyonder", user_id: "operator", ...row }));
      const quests = [{ id: "r", user_id: "operator", category: "Ascension Ritual", status: "completed", linked_skill_ids: ["t3"], updated_at: new Date(Date.now() - ritualDoneDaysAgo * DAY).toISOString() }];
      const db = database({ skills, quests });
      const bump = helper("supabase/functions/mavis-actions/index.ts", "bumpLinkedSkillProficiency", {
        ...sefirot, ...dwell, ACTING_CATEGORY: "Acting", isActingQuest, SKILL_TIER_PROMOTION, promoteSkill, abilityDividends, DIGESTION_GATE_ENABLED: true,
        computeProficiencyGain: () => 15,
        logActivity: async (_sb: unknown, _uid: string, _type: string, text: string) => { db.logs.push(text); },
      });
      return { db, skills, bump };
    };
    const young = build(2);
    await young.bump(young.db.sb, "operator", ["t4"], 500, "Extreme");
    expect(young.skills.find(s => s.id === "t4")?.proficiency).toBe(99);
    expect(young.db.logs.some(t => t.includes("digesting") && t.includes("holds at 99%"))).toBe(true);
    // 95 + 15 = 110 would be reached; 11 points are over the 99% cap and deepen the abilities (least progressed first).
    expect(young.skills.find(s => s.id === "ab1")?.proficiency).toBe(11);
    expect(young.skills.find(s => s.id === "ab2")?.proficiency).toBe(20);
    expect(young.db.logs.some(t => t.includes("went into its abilities"))).toBe(true);

    const old = build(dwell.MIN_DWELL_DAYS + 2);
    const result = await old.bump(old.db.sb, "operator", ["t4"], 500, "Extreme");
    expect(old.skills.find(s => s.id === "t4")?.proficiency).toBe(100);
    expect(result.ready_to_digest).toEqual(["Eclipse Agent"]);
  });

  it("an acting quest trains its limb and nothing else: no trunk anchor, no convergence bonus", async () => {
    const skills = [
      { id: "trunk", name: "Black Sun", is_sovereign_trunk: true, parent_skill_id: null },
      { id: "aux", name: "Error", parent_skill_id: null },
      { id: "tseq", name: "Trunk sequence", parent_skill_id: "trunk", proficiency: 40 },
      { id: "aseq", name: "Closer", parent_skill_id: "aux", proficiency: 40 },
    ].map(row => ({ tier: 1, unlocked: true, proficiency: 0, category: "Beyonder", user_id: "operator", ...row }));
    const db = database({ skills });
    const bump = helper("supabase/functions/mavis-actions/index.ts", "bumpLinkedSkillProficiency", {
      ...sefirot, ...dwell, ACTING_CATEGORY: "Acting", isActingQuest, SKILL_TIER_PROMOTION, promoteSkill, abilityDividends, DIGESTION_GATE_ENABLED: true,
      computeProficiencyGain: () => 10,
      logActivity: async (_sb: unknown, _uid: string, _type: string, text: string) => { db.logs.push(text); },
    });
    const acting = await bump(db.sb, "operator", ["aseq"], 100, "Normal", { category: "Acting", title: "Act the role: Closer" });
    expect(skills.find(s => s.id === "aseq")?.proficiency).toBe(50);
    expect(skills.find(s => s.id === "tseq")?.proficiency).toBe(40);   // unchanged
    expect(acting?.convergence_points ?? 0).toBe(0);
    // A quest MAVIS wrote in chat, with no category but described as an acting quest, is recognised the same way.
    const fromChat = await bump(db.sb, "operator", ["aseq"], 100, "Normal", { category: null, title: "Lobby Espionage: Social Charm Acting", description: "Retroactive Acting Quest (Dec 24): live digestion of Seer and Assassin" });
    expect(fromChat?.convergence_points ?? 0).toBe(0);
    expect(skills.find(s => s.id === "tseq")?.proficiency).toBe(40);
    // An ordinary quest on the limb alone ALSO leaves the trunk untouched now: a quest advances what it is about.
    const limbOnly = await bump(db.sb, "operator", ["aseq"], 100, "Normal", { category: "Side", title: "Practise Closer" });
    expect(limbOnly?.convergence_points ?? 0).toBe(0);
    expect(skills.find(s => s.id === "tseq")?.proficiency).toBe(40);
    // Only a quest that targets the trunk on purpose (its sequence is linked) feeds it: half direct gain plus the 10% bonus.
    const both = await bump(db.sb, "operator", ["aseq", "tseq"], 100, "Normal", { category: "Side", title: "Lead the Closer negotiation" });
    expect(both?.convergence_points).toBe(1);
    expect(skills.find(s => s.id === "tseq")?.proficiency).toBeGreaterThan(40);
  });

  it("a quest that targets only the trunk's own sequence gives it its full gain and no convergence", async () => {
    const skills = [
      { id: "trunk", name: "Black Sun", is_sovereign_trunk: true, parent_skill_id: null },
      { id: "tseq", name: "Trunk sequence", parent_skill_id: "trunk", proficiency: 40 },
    ].map(row => ({ tier: 1, unlocked: true, proficiency: 0, category: "Beyonder", user_id: "operator", ...row }));
    const db = database({ skills });
    const bump = helper("supabase/functions/mavis-actions/index.ts", "bumpLinkedSkillProficiency", {
      ...sefirot, ...dwell, ACTING_CATEGORY: "Acting", isActingQuest, SKILL_TIER_PROMOTION, promoteSkill, abilityDividends, DIGESTION_GATE_ENABLED: true,
      computeProficiencyGain: () => 10,
      logActivity: async (_sb: unknown, _uid: string, _type: string, text: string) => { db.logs.push(text); },
    });
    const r = await bump(db.sb, "operator", ["tseq"], 100, "Normal", { category: "Acting", title: "Act the role: Trunk sequence" });
    expect(skills.find(s => s.id === "tseq")?.proficiency).toBe(50);
    expect(r?.convergence_points ?? 0).toBe(0);
  });

  it("moves a general skill up a tier at 100% and starts the percentage again with the overflow", async () => {
    const skills = [
      { id: "sales", name: "Sales Mastery", category: "Business", tier: 5, proficiency: 98, unlocked: true, parent_skill_id: null as string | null, user_id: "operator" },
    ];
    const db = database({ skills });
    const bump = helper("supabase/functions/mavis-actions/index.ts", "bumpLinkedSkillProficiency", {
      ...sefirot, ...dwell, ACTING_CATEGORY: "Acting", isActingQuest, SKILL_TIER_PROMOTION, promoteSkill, abilityDividends, DIGESTION_GATE_ENABLED: true,
      computeProficiencyGain: () => 5,
      logActivity: async (_sb: unknown, _uid: string, _type: string, text: string) => { db.logs.push(text); },
    });
    await bump(db.sb, "operator", ["sales"], 50, "Extreme");
    expect(skills[0].tier).toBe(6);
    expect(skills[0].proficiency).toBe(3);
    expect(db.logs.some(t => t.includes("Tier 5 -> Tier 6"))).toBe(true);
  });

  it("passes a share of an ability's gain up to its sequence, and a quest that links only the ability still moves the sequence", async () => {
    const skills = [
      { id: "root", name: "Door", parent_skill_id: null as string | null, proficiency: 0 },
      { id: "seq", name: "Apprentice", parent_skill_id: "root", proficiency: 40 },
      { id: "abl", name: "Efficient Movement", parent_skill_id: "seq", proficiency: 10 },
    ].map(row => ({ tier: 1, unlocked: true, category: "Beyonder", user_id: "operator", ...row }));
    const db = database({ skills });
    const bump = helper("supabase/functions/mavis-actions/index.ts", "bumpLinkedSkillProficiency", {
      ...sefirot, ...dwell, ACTING_CATEGORY: "Acting", isActingQuest, SKILL_TIER_PROMOTION, promoteSkill, abilityDividends, DIGESTION_GATE_ENABLED: true,
      computeProficiencyGain: () => 8,
      logActivity: async (_sb: unknown, _uid: string, _type: string, text: string) => { db.logs.push(text); },
    });
    await bump(db.sb, "operator", ["abl"], 50, "Normal"); // only the ability is linked
    expect(skills.find(s => s.id === "abl")?.proficiency).toBe(18);   // its own +8
    expect(skills.find(s => s.id === "seq")?.proficiency).toBe(42);   // +25% of 8 = +2 from its ability
    expect(db.logs.some(t => t.includes("40% -> 42%") && t.includes("from its abilities"))).toBe(true);
  });

  it("loads Telegram identity, stats, quests and energy using real schema fields", async () => {
    const profile = { id: "operator", inscribed_name: "Calvin", level: 40, rank: "C", current_form: "Base", xp: 25,
      xp_to_next_level: 500, stat_str: 21, stat_agi: 22, stat_int: 23, stat_vit: 24, stat_wis: 25, stat_cha: 26, stat_lck: 27, arc_story: "Arc" };
    const energy = { user_id: "operator", type: "Aura", current_value: 35, max_value: 100, status: "Stable" };
    const db = database({ profiles: [profile], energy_systems: [energy] }, {
      profiles: Object.keys(profile), energy_systems: Object.keys(energy),
    });
    const load = helper("supabase/functions/mavis-telegram-bot/index.ts", "loadAppContext", {
      sb: db.sb, formatBeyonderTree: () => "",
      fetchAllRows: async (_sb: unknown, table: string, cols: string) => {
        if (table !== "quests") return [];
        const quest = { id: "quest", title: "Training", type: "Daily", status: "active", progress_current: 2,
          progress_target: 5, description: "Practice", linked_skill_ids: [] as string[] };
        for (const col of cols.split(",")) if (!(col in quest)) throw new Error(`column quests.${col} does not exist`);
        return [quest];
      },
    });
    const context = await load("operator");
    expect(context).toContain("Calvin — Lv40 C | Form: Base");
    expect(context).toContain("STR:21 AGI:22 INT:23 VIT:24 WIS:25 CHA:26 LCK:27");
    expect(context).toContain('"Training" [Daily] 2/5');
    expect(context).toContain("Aura:35/100[Stable]");
  });
});