// Who may call a private edge function. Pure, so it can be tested; guard.ts supplies the env and the auth lookup.

export interface CallerDeps {
  serviceKey: string;
  operatorIds: string[];
  /** The user id behind a bearer token, or null when it is not a real user session. */
  userIdFor: (token: string) => Promise<string | null>;
}

export function bearerOf(header: string | null): string {
  return (header ?? "").replace(/^Bearer\s+/i, "").trim();
}

/** 200 = let through, 401 = not signed in, 403 = signed in but not an operator. */
export async function callerStatus(authorization: string | null, deps: CallerDeps): Promise<200 | 401 | 403> {
  const token = bearerOf(authorization);
  if (!token) return 401;
  if (deps.serviceKey && token === deps.serviceKey) return 200;
  const uid = await deps.userIdFor(token);
  if (!uid) return 401;
  return deps.operatorIds.includes(uid) ? 200 : 403;
}
