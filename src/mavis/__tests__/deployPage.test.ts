import { describe, expect, it } from "vitest";
import { extractHtml } from "../../../supabase/functions/_shared/deployPage";

describe("extractHtml", () => {
  const page = "<!DOCTYPE html><html><body>Hi</body></html>";

  it("strips code fences and chatter", () => {
    expect(extractHtml("Here you go:\n```html\n" + page + "\n```")).toBe(page);
    expect(extractHtml("<html><body>Hi</body></html>")).toBe("<html><body>Hi</body></html>");
  });

  it("refuses a cut-off or non-HTML reply", () => {
    expect(() => extractHtml("<!DOCTYPE html><html><body>Hi")).toThrow();
    expect(() => extractHtml("I can't do that.")).toThrow();
  });
});
