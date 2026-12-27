import { describe, expect, it } from "vitest";
import { claimedNames } from "../../../supabase/functions/_shared/truthCheck";

describe("claimedNames", () => {
  it("takes names only from sentences that claim a save", () => {
    expect(claimedNames(['I saved **Night Run** as a quest. Tell me about "Dawn Watch".'])).toEqual(["Night Run"]);
  });
  it("ignores offers and admissions", () => {
    expect(claimedNames(['Should I have it saved as "Iron Path"?', 'Nothing was saved for "Iron Path".'])).toEqual([]);
  });
});
