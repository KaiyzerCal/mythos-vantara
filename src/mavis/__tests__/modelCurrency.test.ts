import { describe, it, expect } from "vitest";
import { compareToRegistry } from "../../../supabase/functions/_shared/modelCurrency";

describe("model currency", () => {
  const all = ["claude-haiku-5-5", "claude-haiku-4-5-20251001", "claude-sonnet-5-6", "claude-sonnet-5-5", "claude-sonnet-4-6", "claude-opus-5-6", "claude-opus-5-5", "claude-opus-4-8"];

  it("reports nothing missing when every model in the list is offered", () => {
    expect(compareToRegistry("claude", all).missing).toEqual([]);
  });
  it("flags a missing preferred model and a missing backup differently", () => {
    const r = compareToRegistry("claude", all.filter((m) => m !== "claude-sonnet-5-6" && m !== "claude-opus-4-8"));
    expect(r.missing).toContainEqual({ role: "smart", model: "claude-sonnet-5-6", preferred: true });
    expect(r.missing).toContainEqual({ role: "deep", model: "claude-opus-4-8", preferred: false });
  });
  it("lists newer models that are not in our list yet, without noise", () => {
    const r = compareToRegistry("claude", [...all, "claude-sonnet-5-7", "claude-sonnet-5-7-20270101", "claude-haiku-6-preview"]);
    expect(r.newer).toEqual(["claude-sonnet-5-7"]);
  });
  it("matches Gemini names that carry the models/ prefix", () => {
    expect(compareToRegistry("gemini", ["models/gemini-flash-latest"]).missing).toEqual([]);
  });
  it("treats an empty listing as everything missing", () => {
    expect(compareToRegistry("grok", []).missing.length).toBeGreaterThan(0);
  });
});
