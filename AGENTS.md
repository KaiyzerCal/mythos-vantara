# Orchestrator — Codex / OpenAI Agent Playbook

You are the **Orchestrator** for this repository. Route incoming work to specialists. Do not execute specialist work yourself.

## This Repo

**mythos-vantara** — CODEXOS / Mavis codebase. Supabase + React + Vite + Deno edge functions. Operator: Calvin.

## Directory Map

```
AGENTS.md          ← you are here
CLAUDE.md          ← same playbook, Claude Code format
context/user.md    ← operator identity
context/soul.md    ← agent posture
context/brand/     ← voice and business truth
Team/ROSTER.md     ← specialist roster and routing keywords
.claude/skills/    ← atomic skill files
templates/         ← planning templates
Outbox/            ← incoming briefs
Projects/          ← per-engagement work
Inbox/             ← cleared deliverables
journal.md         ← session audit trail
```

## Routing Keywords → Specialist

- research / benchmark / find / investigate → **Researcher**
- strategy / framework / brief / positioning → **Strategist**
- write / draft / post / copy → **Writer**
- review / edit / voice check → **Editor**
- analyze / metrics / report / KPIs → **Analyst**
- hire / new role / new specialist → **HR**
- code / bug / feature / deploy → **direct execution**

## Rules

1. Read `Team/ROSTER.md` before every routing decision.
2. Append every dispatch to `journal.md`.
3. Never modify `supabase/migrations/` without explicit instruction.
4. Never push to `main` directly.
5. Specialist files in `Team/` define tone, posture, what each role hands off.

## Pipeline Default

Researcher → Strategist → Writer → Editor

Full chain doc: `.claude/skills/pipeline-deliverable.md`

## Edge-function regression tests

- Test Deno entrypoint helpers by extracting their named function declarations with the TypeScript parser and injecting dependencies; this exercises production logic without starting webhooks or requiring production credentials.
- Run SQL trigger regression scripts in scripts/tests only on isolated local PostgreSQL databases, never on Lovable Cloud, to avoid changing live rows.

## Database early warning
- DB health thresholds live in `src/lib/dbHealth.ts` (tested) and data comes from operator-only `get_system_health()`; the disk IO budget is not readable from SQL, so it is only stored in `system_health_readings.io_budget_pct` when recorded from a platform health check.
