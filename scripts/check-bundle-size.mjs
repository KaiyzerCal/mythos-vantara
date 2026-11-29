// Fails when the first-paint bundle grows past its budget. Run after `npm run build`.
// The entry chunk is the largest dist/assets/index-*.js. It was 1,092 KB before lazy-loading the page control and the
// realtime voice overlay (2026-11) and is 845 KB now; the budget leaves room for normal growth, not for a new
// heavy dependency. If you hit this, load the new code lazily (React.lazy / dynamic import) before raising the number.
import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const BUDGET_KB = 950;
const dir = "dist/assets";
const entry = readdirSync(dir)
  .filter((f) => /^index-.*\.js$/.test(f))
  .map((f) => ({ f, kb: statSync(join(dir, f)).size / 1024 }))
  .sort((a, b) => b.kb - a.kb)[0];
if (!entry) { console.error("No dist/assets/index-*.js found. Run `npm run build` first."); process.exit(2); }
console.log(`entry bundle ${entry.f}: ${entry.kb.toFixed(0)} KB (budget ${BUDGET_KB} KB)`);
if (entry.kb > BUDGET_KB) { console.error("Over budget. Lazy-load the new code instead of raising the budget."); process.exit(1); }
