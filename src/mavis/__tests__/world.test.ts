import { takePitches, worldText } from "../../../supabase/functions/_shared/oasis";
import { describe, expect, it } from "vitest";
import { HUBS } from "../../lib/navHubs";
import { BUILDINGS, blockFor, levelFor, npcsFrom, placeBuildings } from "../../lib/world";

describe("oasis world", () => {
  it("puts every building on its own block and leads to a real page", () => {
    expect(new Set(BUILDINGS.map((b) => b.at.join())).size).toBe(BUILDINGS.length);
    const pages = HUBS.flatMap((h) => h.pages.map((p) => p.to));
    for (const b of BUILDINGS) expect(pages).toContain(b.to);
  });

  it("leaves an empty plot until there is a record, and keeps one of each persona", () => {
    expect(levelFor(BUILDINGS[1], 0)).toBe(0);
    expect(levelFor(BUILDINGS[1], 427)).toBe(4);
    const npcs = npcsFrom([
      { id: "1", name: "Lilu", role: "girlfriend", archetype: "", is_active: true },
      { id: "2", name: "Lilu ", role: "girlfriend", archetype: "", is_active: true },
      { id: "3", name: "Odin", role: "mentor", archetype: "", is_active: false },
    ]);
    expect(npcs.map((n) => n.name)).toEqual(["MAVIS", "Nora Vale", "Lilu"]);
  });
});

describe("the Oasis additions", () => {
  it("gives every new place its own block outside the first city", () => {
    const blocks = Array.from({ length: 40 }, (_, i) => blockFor(i));
    expect(new Set(blocks.map(String)).size).toBe(40);
    expect(blocks.every(([x, y]) => x >= 4 || y >= 4)).toBe(true);
  });
  it("draws only approved places", () => {
    const p = { id: "1", name: "Lantern Pier", kind: "water", about: "", proposed_by: "Lilu", level: 1 };
    expect(placeBuildings([{ ...p, status: "proposed" }])).toEqual([]);
    expect(placeBuildings([{ ...p, status: "approved" }])[0].roof).toBe("water");
  });
  it("lifts build ideas out of a reply", () => {
    const { text, pitches } = takePitches("We need a place to sit.\n[[BUILD: Moon Garden | garden | Quiet benches.]]", "Lilu");
    expect(text).toBe("We need a place to sit.");
    expect(pitches).toEqual([{ name: "Moon Garden", kind: "garden", about: "Quiet benches.", by: "Lilu" }]);
  });
  it("counts waiting and built places in what residents are told", () => {
    const text = worldText({ places: [{ name: "Moon Garden", kind: "garden", about: "a", proposed_by: "Lilu", status: "approved", level: 2 }], events: [{ actor: "MAVIS", text: "walked the pier" }] });
    expect(text).toContain("Moon Garden (garden, level 2");
    expect(text).toContain("MAVIS: walked the pier");
  });
});
