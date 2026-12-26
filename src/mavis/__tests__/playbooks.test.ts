import { describe, expect, it } from "vitest";
import { buildMavisPrompt } from "../../../supabase/functions/mavis-chat/promptBuilder";
import { trimPlaybooks } from "../../../supabase/functions/mavis-chat/playbooks";

const full = buildMavisPrompt({ inscribed_name: "x" } as any, "PRIME", {}, "Calvin", false);

describe("trimPlaybooks", () => {
  it("drops occasional how-to blocks from small talk but keeps their action names", () => {
    const small = trimPlaybooks(full, "how are my quests looking today?");
    expect(full.length - small.length).toBeGreaterThan(30000);
    for (const heading of ["SOCIAL CONTENT PIPELINE", "VIDEO NARRATION", "CHILDREN'S STORY", "VISION & GESTURE SYSTEM", "STOCK ANALYSIS ENGINE"]) {
      expect(small).toContain(`${heading}: available`);
    }
    expect(small).toContain("create_quest");
    expect(small).toContain("deploy_page");
  });

  it("keeps a block when the conversation is about it", () => {
    const text = "post this video to instagram, tell a bedtime story, check my camera vitals and the stock ticker";
    expect(trimPlaybooks(full, text)).toBe(full);
  });
});
