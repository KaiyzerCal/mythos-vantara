import { describe, expect, it, vi } from "vitest";
import { executeAction, setDefaultHandler } from "../actionExecutor";

describe("deploy_page approval", () => {
  it("waits for approval whether the payload is flat or nested", async () => {
    const run = vi.fn();
    setDefaultHandler(run);
    for (const payload of [{ type: "deploy_page", title: "T", brief: "b" }, { type: "deploy_page", params: { title: "T", brief: "b" } }]) {
      const result = await executeAction({ type: "deploy_page", raw: "", payload });
      expect(result.status).toBe("pending_confirmation");
    }
    expect(run).not.toHaveBeenCalled();
  });
});
