import { describe, it, expect } from "vitest";
import { isImageRequest } from "../../../supabase/functions/_shared/imageIntent";

describe("isImageRequest", () => {
  it.each([
    "generate an image of a black sun over a city",
    "Create a logo for my agency",
    "make me a picture of a samurai at dawn",
    "can you draw a dragon",
    "design a poster for the launch",
    "illustrate the Door pathway",
    "draw me a map of the sequences",
  ])("fires on an explicit request: %s", (m) => expect(isImageRequest(m)).toBe(true));

  it.each([
    "give me your opinion on this idea",
    "show me my quests",
    "imagine you are my coach and review my week",
    "what is the best way to render a verdict on this?",
    "tell me about a photo of my vault entry",
    "don't make any images, just give me your opinion",
    "no pictures please, I want your read on this",
    "visualize my progress this month in words",
  ])("does not fire on talk that only shares a word: %s", (m) => expect(isImageRequest(m)).toBe(false));

  it("does not fire on a long message about photos and AI-generated content", () => {
    const long = "A phone-first web game that makes people harder to scam. Players swipe through photos, voice clips and text messages and answer AI or real. Every item needs provenance fields: source, generator, verified_by. Best technique is matched pairs: a real photo plus an AI version of the same scene. We drafted a photo shot list with 24 scenes and AI prompts. Please generate an honest read: is the concept strong? ".repeat(2);
    expect(isImageRequest(long)).toBe(false);
  });
});
