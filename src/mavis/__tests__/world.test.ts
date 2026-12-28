import { describe, expect, it } from "vitest";
import { HUBS } from "../../lib/navHubs";
import { BUILDINGS, levelFor, npcsFrom } from "../../lib/world";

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
    expect(npcs.map((n) => n.name)).toEqual(["Nora Vale", "Lilu"]);
  });
});
