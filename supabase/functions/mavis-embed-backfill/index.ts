// Fill in embeddings for entries written before semantic search existed.
//
// This function is the reason the feature is real rather than nominal. The
// database already had eight vector columns before this work and almost
// nothing in them — mavis_memory holds 2632 rows and zero embeddings. A
// column with no data behaves exactly like a broken search: every query
// returns nothing, and the model reports it cannot find the entry. So the
// backfill ships with the schema, not after it.
//
// Resumable by construction: it only ever selects rows WHERE embedding IS
// NULL, so re-running continues where it stopped and running it twice is
// harmless. Call it repeatedly until `remaining` reaches 0.

import { operatorServe } from "../_shared/guard.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.4";
import { embedText, embeddableText, embeddingKey, lastEmbeddingFailure } from "../_shared/embedding.ts";
import { EMBEDDABLE_TABLES } from "../_shared/embeddableTables.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

/** Kept small: each row is one embedding API call, and the function has a wall clock. */
const DEFAULT_BATCH = 25;
const MAX_BATCH = 100;


// Table -> embedded-column config, shared with reembedRow.ts so both write-time and backfill paths read the same mapping.
const TABLES = EMBEDDABLE_TABLES;

/**
 * Narrow a query to rows that can actually produce an embedding.
 *
 * Without this the backfill cannot finish. 89 of mavis_memory's rows have
 * empty content, and an unordered scan returns them first — so a run spent
 * most of its batch re-reading the same dead rows (a batch of 100 embedded
 * about 36), and `remaining` could never fall below 89, leaving the cron to
 * spin forever on work it was never able to complete.
 *
 * Matched against a blank pattern rather than compared to '': `content <> ''`
 * is true for "   ", so a whitespace-only row would still be selected on
 * every run and would re-break termination the same way. The regex covers
 * empty, whitespace-only and NULL in one filter — `NULL !~ ...` is NULL,
 * which PostgREST drops.
 *
 * A titled table can still qualify on its title alone, which is why those
 * use `or` rather than testing the body by itself. Both forms were checked
 * against the running PostgREST before being relied on here.
 */
const BLANK = "^[[:space:]]*$";

// deno-lint-ignore no-explicit-any
function onlyEmbeddable(q: any, titleCol: string | undefined, bodyCol: string, bodyIsJson?: boolean): any {
  // jsonb has no `~` (regex match) operator, so the blank-pattern filter
  // that works for every text column 400s outright on one. IS NOT NULL is
  // the closest equivalent PostgREST offers for jsonb — it won't catch an
  // empty object/array the way the regex catches whitespace-only text, but
  // it does exclude true NULLs, which is what makes the count in the second
  // call agree with what the select actually returned.
  const bodyClause = bodyIsJson ? `${bodyCol}.not.is.null` : `${bodyCol}.not.match.${BLANK}`;
  if (titleCol) return q.or(`${titleCol}.not.match.${BLANK},${bodyClause}`);
  return bodyIsJson ? q.not(bodyCol, "is", null) : q.not(bodyCol, "match", BLANK);
}

const serve = operatorServe();
serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });

  try {
    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    );

    const body = await req.json().catch(() => ({}));
    const userId: string = String(body.user_id ?? body.userId ?? "").trim();
    const scope: string = String(body.scope ?? "all").trim().toLowerCase();
    const batch = Math.min(Math.max(Number(body.batch ?? DEFAULT_BATCH), 1), MAX_BATCH);

    if (!userId) return json({ error: "user_id is required" }, 400);
    if (!embeddingKey()) {
      // Said plainly rather than reported as success with zero embedded, which
      // is what makes an empty vector column look like a working feature.
      return json({ error: "no embedding key configured (OPENAI_API / OPENAI_API_KEY)" }, 503);
    }

    const wanted = scope === "all" ? Object.keys(TABLES) : [scope].filter((k) => k in TABLES);
    if (wanted.length === 0) {
      return json({ error: `unknown scope "${scope}"`, scopes: Object.keys(TABLES) }, 400);
    }

    const report: Record<string, { embedded: number; failed: number; remaining: number }> = {};

    for (const key of wanted) {
      const { table, titleCol, bodyCol, dims, bodyIsJson } = TABLES[key];
      const idCol = TABLES[key].idCol ?? "id";
      const cols = titleCol ? `${idCol},${titleCol},${bodyCol}` : `${idCol},${bodyCol}`;

      const { data: rows, error } = await onlyEmbeddable(
        supabase.from(table).select(cols).eq("user_id", userId).is("embedding", null),
        titleCol,
        bodyCol,
        bodyIsJson,
      ).limit(batch);
      if (error) throw new Error(`${table}: ${error.message}`);

      let embedded = 0;
      let failed = 0;

      // `as unknown as` because the select list is built from variables:
      // supabase-js parses select strings at the type level and a dynamic
      // template yields ParserError rather than a row type, which a direct
      // cast is not allowed to bridge (TS2352). deno-check caught this; tsc
      // never sees this directory.
      for (const row of (rows ?? []) as unknown as Record<string, unknown>[]) {
        // jsonb comes back parsed, not stringified — embeddableText's plain
        // concatenation would otherwise embed the literal text
        // "[object Object]" rather than anything the row actually says.
        const body = bodyIsJson ? JSON.stringify(row[bodyCol] ?? "") : row[bodyCol];
        const text = embeddableText(titleCol ? row[titleCol] : "", body);
        if (!text || text === '""' || text === "{}" || text === "[]") {
          // onlyEmbeddable excludes blank rows at the query level, so this is
          // a backstop for anything that slips past it — a row emptied
          // between the select and this loop, or a jsonb value that
          // stringifies to an empty shape IS NOT NULL can't see. Left NULL
          // on purpose: marking it done would need a sentinel vector, and a
          // row with no text is not findable anyway.
          failed++;
          continue;
        }
        const vec = await embedText(text, dims);
        if (!vec) { failed++; continue; }

        const { error: upErr } = await supabase
          .from(table)
          .update({ embedding: vec })
          .eq(idCol, String(row[idCol]))
          .eq("user_id", userId);
        if (upErr) { failed++; continue; }
        embedded++;
      }

      // Counted through the same filter as the select. If it were not, the
      // rows this can never embed would hold `remaining` above zero and
      // `done` would never become true.
      const { count } = await onlyEmbeddable(
        supabase
          .from(table)
          .select(idCol, { count: "exact", head: true })
          .eq("user_id", userId)
          .is("embedding", null),
        titleCol,
        bodyCol,
        bodyIsJson,
      );

      report[key] = { embedded, failed, remaining: count ?? 0 };
    }

    const remaining = Object.values(report).reduce((n, r) => n + r.remaining, 0);
    const embedded = Object.values(report).reduce((n, r) => n + r.embedded, 0);
    // Non-null only when this run attempted embeddings and its last attempt
    // failed. Without it the response is "embedded 0, failed 100" with no
    // cause — which is all anyone saw for six days when the OpenAI account
    // ran out of credit. (A run that embedded some rows and then hit a
    // failure still reports it: a partial outage is still an outage.)
    const failureReason = embedded === 0 || Object.values(report).some((r) => r.failed > 0)
      ? lastEmbeddingFailure()
      : null;
    return json({ ok: true, batch, report, remaining, done: remaining === 0, ...(failureReason ? { embedding_error: failureReason } : {}) });
  } catch (err) {
    return json({ error: (err as Error)?.message ?? String(err) }, 500);
  }
});
