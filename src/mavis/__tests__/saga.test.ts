import { describe, expect, it } from "vitest";
import { rankForLevel, RANK_LADDER } from "../../../supabase/functions/_shared/ranks";
import { bossFor, bossTitle, chapters, currentChapter, nextChapter } from "../../lib/saga";
import { todaysQuests } from "../../lib/todayList";

describe("ranks", () => {
  it("climbs from F through the bonus ranks to X", () => {
    expect([1, 19, 20, 55, 70, 75, 80, 85, 90, 95, 100, 400].map(rankForLevel))
      .toEqual(["F", "F", "E", "B", "S", "S+", "SS", "SS+", "SSS", "SSS+", "X", "X"]);
    expect(RANK_LADDER.map((r) => r.rank)).toHaveLength(13);
  });
});

describe("story", () => {
  it("never runs out of chapters", () => {
    expect(currentChapter(55).rank).toBe("B");
    expect(nextChapter(55)?.level).toBe(60);
    expect(currentChapter(125).title).toBe("Ascension 2");
    expect(nextChapter(125)?.level).toBe(130);
    expect(new Set(chapters(200).map((c) => c.district)).size).toBe(chapters(200).length);
  });

  it("knows whether a chapter's boss is open or beaten", () => {
    const c = currentChapter(55);
    const q = (status: string) => ({ id: status, title: bossTitle(c, "ship it"), status });
    expect(bossFor(c, [q("failed")])).toBeNull();
    expect(bossFor(c, [q("failed"), q("active")])?.status).toBe("active");
    expect(bossFor(c, [q("active"), q("completed")])?.status).toBe("completed");
  });
});

describe("today", () => {
  it("puts System dailies first and leaves bosses to the Story", () => {
    const q = (id: string, extra: object = {}) => ({ id, title: id, status: "active", type: "side", xp_reward: 10, ...extra });
    const list = todaysQuests([q("side"), q("boss", { category: "Boss" }), q("due", { deadline: "2027-01-02T00:00:00Z" }), q("sys", { category: "System Daily" })], new Date("2027-01-01T12:00:00Z"));
    expect(list.map((x) => x.id)).toEqual(["sys", "due", "side"]);
  });
});
