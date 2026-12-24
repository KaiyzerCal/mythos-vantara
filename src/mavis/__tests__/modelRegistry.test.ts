import { describe, it, expect, beforeEach } from "vitest";
import { candidatesFor, isModelUnusable, markModelDead, resetDeadModels, withModelFallback, MODELS } from "../../../supabase/functions/_shared/modelRegistry";

describe("model registry", () => {
  beforeEach(() => resetDeadModels());

  it("lists the requested model first, then the backups for the same job", () => {
    expect(candidatesFor("claude", "claude-haiku-4-5-20251001")).toEqual(["claude-haiku-4-5-20251001", "claude-haiku-5-5"]);
    expect(candidatesFor("claude", "claude-sonnet-5-5")).toEqual(["claude-sonnet-5-5", "claude-sonnet-5-6", "claude-sonnet-4-6"]);
  });
  it("leaves an unknown model alone", () => {
    expect(candidatesFor("claude", "something-else")).toEqual(["something-else"]);
  });
  it("skips a dead model, and tries everything again if all are dead", () => {
    markModelDead("claude-sonnet-5-5", "gone");
    expect(candidatesFor("claude", "claude-sonnet-5-5")).toEqual(["claude-sonnet-5-6", "claude-sonnet-4-6"]);
    markModelDead("claude-sonnet-5-6", "gone");
    markModelDead("claude-sonnet-4-6", "gone");
    expect(candidatesFor("claude", "claude-sonnet-5-5")).toEqual(["claude-sonnet-5-5", "claude-sonnet-5-6", "claude-sonnet-4-6"]);
  });
  it("forgets a dead model after its hold expires", () => {
    markModelDead("claude-haiku-5-5", "gone", 1000, 500);
    expect(candidatesFor("claude", "claude-haiku-5-5", 1600)).toEqual(["claude-haiku-5-5", "claude-haiku-4-5-20251001"]);
  });

  describe("isModelUnusable", () => {
    it("recognises retired and unknown models", () => {
      expect(isModelUnusable(404, '{"error":{"type":"not_found_error","message":"model: claude-x"}}')).toBe(true);
      expect(isModelUnusable(404, "This model models/gemini-2.0-flash is no longer available")).toBe(true);
      expect(isModelUnusable(404, "The model `gpt-4-old` does not exist")).toBe(true);
      expect(isModelUnusable(400, "model gpt-x is not supported")).toBe(true);
      expect(isModelUnusable(400, "thinking.budget_tokens is not supported for this model")).toBe(true);
    });
    it("does not treat rate limits, credit or a plain bad request as a dead model", () => {
      expect(isModelUnusable(429, "rate limit exceeded")).toBe(false);
      expect(isModelUnusable(402, "credit balance too low")).toBe(false);
      expect(isModelUnusable(400, "messages: roles must alternate")).toBe(false);
      expect(isModelUnusable(500, "internal error")).toBe(false);
      expect(isModelUnusable(404, "route not found")).toBe(false);
    });
  });

  describe("withModelFallback", () => {
    it("moves to the next model when one is retired, and remembers it", async () => {
      const seen: string[] = [];
      const out = await withModelFallback("claude", "claude-sonnet-5-6", async (m) => {
        seen.push(m);
        if (m === "claude-sonnet-5-6") throw Object.assign(new Error("Claude 404: not_found_error model"), { status: 404 });
        return `ok:${m}`;
      });
      expect(out).toBe("ok:claude-sonnet-5-5");
      expect(seen).toEqual(["claude-sonnet-5-6", "claude-sonnet-5-5"]);
      expect(candidatesFor("claude", "claude-sonnet-5-6")).toEqual(["claude-sonnet-5-5", "claude-sonnet-4-6"]);
    });
    it("rethrows other errors untouched so the provider cascade still runs", async () => {
      const boom = Object.assign(new Error("Claude 429: rate limit"), { status: 429 });
      await expect(withModelFallback("claude", "claude-sonnet-5-5", async () => { throw boom; })).rejects.toBe(boom);
    });
    it("throws the last error when every model is gone", async () => {
      await expect(withModelFallback("claude", "claude-haiku-5-5", async () => { throw new Error("Claude 404: model not found"); })).rejects.toThrow("404");
    });
  });

  it("keeps the preferred model first for every Claude job", () => {
    expect(MODELS.claude.fast[0]).toBe("claude-haiku-5-5");
    expect(MODELS.claude.smart[0]).toBe("claude-sonnet-5-6");
    expect(Object.values(MODELS.claude).flat().filter((m) => m.includes("opus"))).toEqual([]);
  });
});
