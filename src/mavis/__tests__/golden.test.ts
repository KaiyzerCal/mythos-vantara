import { describe, expect, it } from "vitest";
import { actionTypes, passes } from "../../../supabase/functions/mavis-eval/golden";

describe("golden request checks", () => {
  it("reads action types out of a reply and judges them", () => {
    const got = actionTypes('Done. :::ACTION{"type":"create_quest","params":{"title":"x"}}:::');
    expect(got).toEqual(["create_quest"]);
    expect(passes(["create_quest"], got)).toBe(true);
    expect(passes(["create_task"], got)).toBe(false);
    expect(passes([], got)).toBe(false);
    expect(passes([], ["recall_memory"])).toBe(true);
  });
});
