import type { ExecutionResult } from "./types";

/** The live address (or the reason there is none) for each page deploy, to show under the reply. */
export function pageOutcomes(results: ExecutionResult[]): string[] {
  return results
    .filter((r) => r.action.type === "deploy_page" && r.status !== "pending_confirmation" && r.message)
    .map((r) => (r.status === "success" ? r.message! : `The page was not published. ${r.message}`));
}
