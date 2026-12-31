import { describe, expect, it } from "vitest";
import { BUILDING_LOOKS, cutOut, residentPrompt } from "../../../supabase/functions/_shared/oasisArt";
import { BUILDINGS } from "@/lib/world";

describe("Oasis pictures", () => {
  it("has a look for every building", () => {
    expect(Object.keys(BUILDING_LOOKS).sort()).toEqual(BUILDINGS.map((b) => b.id).sort());
  });

  it("asks for an original character", () => {
    expect(residentPrompt("a mentor", "#fff")).toContain("does not resemble any existing film, comic");
  });

  it("clears the backdrop but keeps dark parts inside the subject", () => {
    // a 5x5 black picture holding a bright ring with a black middle
    const px = new Uint8ClampedArray(5 * 5 * 4);
    for (let i = 0; i < 25; i++) px[i * 4 + 3] = 255;
    for (const [x, y] of [[1, 1], [2, 1], [3, 1], [1, 2], [3, 2], [1, 3], [2, 3], [3, 3]]) px.set([200, 120, 40], (y * 5 + x) * 4);
    expect(cutOut(px, 5, 5)).toEqual({ x: 1, y: 1, w: 3, h: 3 });
    expect(px[3]).toBe(0);
    expect(px[(2 * 5 + 2) * 4 + 3]).toBe(255);
  });
});
