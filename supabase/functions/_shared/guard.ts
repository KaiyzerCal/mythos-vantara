// Private edge functions are served through this: only the operator, or our own automation holding the
// service-role key, gets to the handler. verify_jwt is not enough (the public anon key passes it), and a
// signed-in stranger is still a stranger. Functions that must stay public (provider webhooks, embedded
// widgets, their own API keys) do not use it; src/mavis/__tests__/functionGuard.test.ts lists them.
import { serve as stdServe } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.4";
import { callerStatus } from "./guardCore.ts";

type Handler = (req: Request) => Response | Promise<Response>;

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

function operatorIds(): string[] {
  return ["TELEGRAM_OPERATOR_USER_ID", "MAVIS_OPERATOR_MAIN_ID", "MAVIS_OPERATOR_CALIYAH_ID", "MAVIS_EXTRA_OPERATOR_IDS"]
    .flatMap((name) => (Deno.env.get(name) ?? "").split(","))
    .map((id) => id.trim())
    .filter(Boolean);
}

async function userIdFor(token: string): Promise<string | null> {
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const { data, error } = await sb.auth.getUser(token);
  return error ? null : data?.user?.id ?? null;
}

const deps = () => ({
  serviceKey: Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "",
  operatorIds: operatorIds(),
  userIdFor,
});

/** The same check on a bare token, for callers that cannot send a header (a browser WebSocket sends it as a message). */
export function tokenStatus(token: unknown): Promise<200 | 401 | 403> {
  return callerStatus(typeof token === "string" ? `Bearer ${token}` : null, deps());
}

/** `allow` lets one kind of request through that proves itself another way, such as a signed webhook. */
export function operatorServe(allow?: (req: Request) => boolean) {
  return (handler: Handler) =>
    stdServe(async (req: Request) => {
      // CORS preflight carries no credentials.
      if (req.method !== "OPTIONS" && !allow?.(req)) {
        const status = await callerStatus(req.headers.get("Authorization"), deps());
        if (status !== 200) {
          return new Response(JSON.stringify({ error: status === 401 ? "Unauthorized" : "Forbidden" }), {
            status,
            headers: { ...CORS, "Content-Type": "application/json" },
          });
        }
      }
      return handler(req);
    });
}
