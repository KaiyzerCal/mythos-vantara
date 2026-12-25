# Replace the Anthropic API key

## What I found (read-only, nothing changed)

**Where the key is used**
- One saved backend secret, `ANTHROPIC_API_KEY`. No key value is written anywhere in the code.
- 137 backend functions plus the shared provider module read it. This includes chat, agent mode, council, voice session, the Telegram bot and most scheduled jobs.
- It is never used in the browser. Other mentions are documentation and local setup scripts only.

**Usage and cost recorded in the app's own usage log (Nov 25 – Dec 25)**

| Model family | Where | Calls | Estimated cost |
|---|---|---|---|
| Claude (agent mode) | agent | 51 | $12.73 |
| Claude Haiku | chat | 21 | $1.57 |
| Claude Sonnet | chat | 3 | $0.68 |
| Claude Opus | – | 0 | $0 |

- Total: 75 Claude calls, about $15 estimated, out of 4,335 logged AI calls. No failures.
- The agent-mode calls are the expensive ones: about 80,000 input tokens each, roughly $0.25 per message.
- No Opus call is recorded, and no function in the code requests an Opus model.

**What this log cannot show**
- Functions that call Anthropic on their own were not logged before Dec 24, so calls from those functions before then are invisible here.
- Costs are estimates from token counts, not Anthropic's bill.
- Usage by anything outside this app that holds the same key. If the Opus burst is not in this log and not in the code, the key being used elsewhere is a real possibility. Only the Anthropic Console (usage by model and by key) can confirm it.

## Steps once approved

1. Delete the saved `ANTHROPIC_API_KEY` secret from the backend.
2. Confirm it is gone from the secret list (name only).
3. Open the secure form for a new `ANTHROPIC_API_KEY`. You paste the new key there, not in chat.
4. Confirm the name is set again (value never read back).
5. Report the result and what was not verified.

## What to expect

- Between steps 1 and 3, Claude is unavailable. Chat and agent mode skip it and continue down the backup order (Groq, Gemini, OpenAI, Grok, Lovable AI). Functions that only use Claude will fail during that gap.
- Deleting the secret here does not disable the old key at Anthropic. To make the old key useless, revoke it in the Anthropic Console under API keys. Only you can do that.
- Running functions may hold the old value until their next start. I will not send a live Claude request unless you ask, so the new key's validity will be unconfirmed.

## Not included

- No code, schema or data changes.
- No function redeployments.

## Optional ideas

- Set a monthly spend limit on the new key in the Anthropic Console.
- After a few days, recheck the usage log, which now also records the direct Claude calls with the exact model.
