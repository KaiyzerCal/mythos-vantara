// Fixed everyday requests and the action MAVIS should answer with. Run after changing prompts or models:
// { action: "golden" }. It asks the model with MAVIS's real system prompt and runs nothing.
export const GOLDEN: Array<{ ask: string; expect: string[] }> = [
  { ask: "Add a quest to finish the coaching landing page this week.", expect: ["create_quest"] },
  { ask: "I slept 6 and a half hours last night. Log it.", expect: ["log_health_metric"] },
  { ask: "Journal this: closed a hard day and still trained.", expect: ["create_journal", "journal"] },
  { ask: "Put a 30 minute planning block on my calendar tomorrow at 3pm.", expect: ["create_calendar_event"] },
  { ask: "Create a task to call the landlord on Monday.", expect: ["create_task"] },
  { ask: "What is the weather where I am today?", expect: ["get_weather"] },
  { ask: "Save a note titled Pricing ideas: offer a three month tier.", expect: ["create_note"] },
  { ask: "Just talking: long day, my head is loud.", expect: [] },
];

export const actionTypes = (reply: string): string[] =>
  [...reply.matchAll(/:::ACTION\s*\{[\s\S]*?"type"\s*:\s*"([a-z_0-9]+)"/g)].map((m) => m[1]);

/** Passes when an expected action is there, or, for plain talk, when nothing is written. */
export function passes(expect: string[], got: string[]): boolean {
  return expect.length ? got.some((t) => expect.includes(t)) : !got.some((t) => /^(create|delete|update|send|log)_/.test(t));
}
