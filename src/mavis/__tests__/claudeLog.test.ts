import { describe, it, expect, vi, beforeEach } from "vitest";

const logged: any[] = [];
const write = (e: any) => { logged.push(e); };
import { claudeFamily, logClaudeCall, postWithModelFallback } from "../../../supabase/functions/_shared/claudeLog";

const reply = (status: number, body: unknown = {}) => new Response(JSON.stringify(body), { status });
const flush = () => new Promise((r) => setTimeout(r, 0));

describe("claude call log", () => {
  beforeEach(() => { logged.length = 0; });

  it("labels the model family the usage log prices by", () => {
    expect(claudeFamily("claude-opus-4-8")).toBe("claude-opus");
    expect(claudeFamily("claude-sonnet-5-6")).toBe("claude-sonnet");
    expect(claudeFamily("claude-haiku-5-5")).toBe("claude-haiku");
    expect(claudeFamily("something")).toBe("claude");
  });

  it("logs the model, the real token counts and the duration, and leaves the caller's response readable", async () => {
    const res = reply(200, { content: [{ type: "text", text: "hi" }], usage: { input_tokens: 1200, output_tokens: 80, cache_read_input_tokens: 800 } });
    logClaudeCall({ system: "You are a design engine.\nMore text", model: "claude-opus-4-8", requestChars: 5000, res, ms: 4200 }, write);
    await flush();
    expect(logged).toHaveLength(1);
    expect(logged[0]).toMatchObject({ lane: "claude-direct", provider: "claude-opus", ms: 4200, ok: true, inChars: 8000, outChars: 320 });
    expect(logged[0].meta).toEqual({ model: "claude-opus-4-8", input_tokens: 2000, output_tokens: 80 });
    expect((await res.json()).content[0].text).toBe("hi");   // the original body was not consumed
  });

  it("still logs a failed call, with its status", async () => {
    logClaudeCall({ system: "x", model: "claude-sonnet-5-6", requestChars: 100, res: new Response("not json", { status: 529 }), ms: 10 }, write);
    await flush();
    expect(logged[0]).toMatchObject({ provider: "claude-sonnet", ok: false, error: "HTTP 529" });
  });

  it("never throws, even for a strange system value", () => {
    expect(() => logClaudeCall({ system: { weird: true }, model: "m", requestChars: 1, res: reply(200), ms: 1 }, write)).not.toThrow();
  });

  describe("postWithModelFallback", () => {
    it("moves to the next model on a 400 or 404 only", async () => {
      const seen: string[] = [];
      const out = await postWithModelFallback(["sonnet", "opus"], async (m) => { seen.push(m); return m === "sonnet" ? reply(400) : reply(200); });
      expect(out.model).toBe("opus");
      expect(seen).toEqual(["sonnet", "opus"]);
    });
    it("stops at the first success and does not try Opus needlessly", async () => {
      const seen: string[] = [];
      const out = await postWithModelFallback(["sonnet", "opus"], async (m) => { seen.push(m); return reply(200); });
      expect(out.model).toBe("sonnet");
      expect(seen).toEqual(["sonnet"]);
    });
    it("returns credit, rate-limit and server errors as they are, without switching models", async () => {
      for (const status of [402, 429, 529, 500]) {
        const seen: string[] = [];
        const out = await postWithModelFallback(["sonnet", "opus"], async (m) => { seen.push(m); return reply(status); });
        expect(out.res.status).toBe(status);
        expect(seen).toEqual(["sonnet"]);
      }
    });
    it("returns the last response when every model refuses", async () => {
      const out = await postWithModelFallback(["a", "b"], async () => reply(404));
      expect(out.res.status).toBe(404);
      expect(out.model).toBe("b");
    });
  });
});
