import { describe, it, expect } from "vitest";
import { cleanFocusRequest, readFocus, renderFocus } from "../../../supabase/functions/_shared/focusLimbs";

describe("focus limbs", () => {
  it("accepts two or three distinct pathways and ignores blanks and repeats", () => {
    expect(cleanFocusRequest(["Error", " error ", "Black_Emperor", ""])).toEqual(["Error", "Black_Emperor"]);
  });
  it("refuses one, or more than three", () => {
    expect(() => cleanFocusRequest(["Error"])).toThrow("Pick 2 or 3");
    expect(() => cleanFocusRequest(["a", "b", "c", "d"])).toThrow("Pick 2 or 3");
    expect(() => cleanFocusRequest(undefined)).toThrow();
  });
  it("round-trips through the note", () => {
    const f = { pathways: ["Error", "Black_Emperor"], set_on: "2026-12-20" };
    expect(readFocus(renderFocus(f))).toEqual(f);
    expect(readFocus("nothing here")).toBeNull();
    expect(readFocus(null)).toBeNull();
  });
});
