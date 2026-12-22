import { describe, it, expect, afterEach } from "vitest";
import { executeAction, setDefaultHandler } from "../actionExecutor";

// A note from the server ("the ritual did not open the next sequence") must reach the caller, so voice can say more than "done".
describe("action notes", () => {
  afterEach(() => setDefaultHandler(async () => undefined));

  it("passes a handler's note through as the result message", async () => {
    setDefaultHandler(async () => "The ritual did NOT open the next sequence.");
    const r = await executeAction({ type: "complete_quest", payload: { type: "complete_quest", params: { title: "x" } }, raw: "{}" });
    expect(r.status).toBe("success");
    expect(r.message).toContain("did NOT open");
  });

  it("adds no message when the handler has nothing to add", async () => {
    setDefaultHandler(async () => undefined);
    const r = await executeAction({ type: "complete_quest", payload: { type: "complete_quest", params: { title: "x" } }, raw: "{}" });
    expect(r.status).toBe("success");
    expect(r.message).toBeUndefined();
  });
});
