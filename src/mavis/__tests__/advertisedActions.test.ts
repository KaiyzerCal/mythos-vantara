// Every action MAVIS is told it can use must have something that runs it.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { routeAction, TASK_ACTIONS } from "../../../supabase/functions/_shared/actionRoutes.ts";

const read = (p: string) => readFileSync(`supabase/functions/${p}`, "utf8");
const prompts = ["mavis-chat/promptBuilder.ts", "mavis-chat/playbooks.ts", "mavis-agent/index.ts"].map(read).join("\n");
const actions = read("mavis-actions/index.ts");
const google = read("_shared/googleViaComposio.ts");

const advertised = [...new Set([...prompts.matchAll(/ACTION\{\\?"type\\?"\s*:\s*\\?"([a-z0-9_]+)/g)].map((m) => m[1]))];

const client = readFileSync("src/mavis/useMavisActionHandlers.ts", "utf8");
const handled = (t: string) =>
  client.includes(`registerActionHandler("${t}"`) ||
  TASK_ACTIONS.has(t) || routeAction(t, {}, "u") !== null ||
  new RegExp(`case\\s+"${t}"|(?:actionType|action\\.type|type)\\s*===\\s*"${t}"|"${t}"\\s*:\\s*"`).test(actions) ||
  new RegExp(`\\b${t}\\s*:`).test(google);

describe("advertised MAVIS actions", () => {
  it("finds the actions in the prompts", () => expect(advertised.length).toBeGreaterThan(200));
  it("every one has a handler", () => expect(advertised.filter((t) => !handled(t))).toEqual([]));
});
