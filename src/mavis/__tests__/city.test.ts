import { describe, expect, it } from "vitest";
import { BUILDINGS } from "../../lib/world";
import { arrange, eraFor, frontier, happiness, hoursLeft, key, newCity, openLand, requestDone, startJob, waiting, earned } from "../../lib/city";

const now = new Date("2026-12-29T12:00:00Z");

describe("oasis city rules", () => {
  it("lets finished quests speed a builder up", () => {
    const job = startJob(2, now); // 3 hours
    expect(hoursLeft(job, [], now)).toBe(3);
    expect(hoursLeft(job, ["2026-12-29T12:00:01Z", "2026-12-29T11:00:00Z"], now)).toBe(2.5);
  });
  it("stores at most twelve hours of essence", () => {
    const city = { ...newCity(now), collectedAt: "2026-12-20T00:00:00Z" };
    expect(waiting(city, 10, now)).toBe(120);
  });
  it("never puts two buildings on one block, even after a move", () => {
    const placed = arrange(BUILDINGS, { core: BUILDINGS[1].at });
    expect(new Set(placed.map((b) => key(b.at))).size).toBe(BUILDINGS.length);
    expect(placed[0].at).toEqual(BUILDINGS[1].at);
  });
  it("offers only fog that touches open land", () => {
    const open = openLand(newCity(now), []);
    expect(frontier(open).has("4,0")).toBe(true);
    expect(frontier(open).has("5,0")).toBe(false);
  });
  it("advances the age with the city and keeps happiness in range", () => {
    expect([eraFor(0), eraFor(25), eraFor(500)]).toEqual([0, 1, 4]);
    expect(happiness([], BUILDINGS, 100)).toBe(0);
  });
  it("counts a favour only for work done after it was asked", () => {
    const request = { kind: "place" as const, what: "garden", since: now.toISOString() };
    const facts: { explored: string | null; questTimes: string[] } = { explored: null, questTimes: [] };
    expect(requestDone(request, { ...facts, places: [{ kind: "garden", built_at: "2026-12-28T00:00:00Z" }] })).toBe(false);
    expect(requestDone(request, { ...facts, places: [{ kind: "garden", built_at: "2026-12-29T13:00:00Z" }] })).toBe(true);
  });

  it("pays essence once for quests, sleep and training", () => {
    const city = newCity(now);
    const at = now.toISOString();
    const day = [{ date: at.slice(0, 10), sleep_duration_minutes: 420, raw_data: { workout_minutes: 45 } }];
    const first = earned(city, [{ created_at: at, xp_amount: 120 }, { created_at: "2020-01-01T00:00:00Z", xp_amount: 500 }], day);
    expect(first.amount).toBe(60 + 150 + 200);
    expect(earned({ ...city, ...first }, [{ created_at: at, xp_amount: 120 }], day).amount).toBe(0);
  });
});
