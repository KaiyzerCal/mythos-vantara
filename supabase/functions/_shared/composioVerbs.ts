// Composio exposes over a thousand toolkit actions (GITHUB_CREATE_ISSUE, SLACK_SEND_MESSAGE, ...), so there is no fixed list to
// special-case. A slug is classified by the verb inside it: any mutating verb forces CONFIRM, even if a read verb also appears
// (safety wins ties). Only a slug with a known read verb and nothing mutating is AUTO. Anything unrecognised is CONFIRM.
// Shared by the browser's confirm gate and by the server, so both agree.

export type SlugClass = "AUTO" | "CONFIRM";

const MUTATING = /_(CREATE|UPDATE|DELETE|REMOVE|SEND|POST|PUBLISH|WRITE|UPLOAD|EXECUTE|RUN|INVITE|SHARE|ADD|SET|ARCHIVE|CANCEL|APPROVE|MERGE|CLOSE|PAY|REFUND|TRANSFER)_/;
const READONLY = /_(GET|LIST|SEARCH|FETCH|FIND|READ|QUERY|VIEW)_/;

export function classifyComposioSlug(toolSlug: unknown): SlugClass {
  const slug = `_${String(toolSlug ?? "").toUpperCase()}_`;
  if (MUTATING.test(slug)) return "CONFIRM";
  if (READONLY.test(slug)) return "AUTO";
  return "CONFIRM";
}
