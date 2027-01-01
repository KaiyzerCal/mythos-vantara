import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { clipFor, lookFor } from "../../components/world/city3d/cast";

describe("oasis characters", () => {
  it("gives everyone a model that is in the app, and you the knight", () => {
    expect(lookFor("operator")).toBe("knight");
    for (const id of ["mavis", "nora", "a", "b", "c", "d", "e"]) {
      expect(lookFor(id)).not.toBe("knight");
      expect(existsSync(`public/models/kaykit/${lookFor(id)}.glb`)).toBe(true);
    }
  });

  it("runs when fast, walks when moving and acts when still", () => {
    expect([clipFor("idle", 2.6), clipFor("idle", 0.6), clipFor("cheer", 0)]).toEqual(["Running_A", "Walking_A", "Cheer"]);
  });
});
