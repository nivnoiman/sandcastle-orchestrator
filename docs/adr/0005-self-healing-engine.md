# Self-healing engine

Runs progress to done without human nudges. The engine owns recovery: every failure goes through `Engine.recover()` before `park()`. An opus Doctor agent is consulted only for judgment parks, and the engine executes its verdict. The Orchestrator Agent becomes optional: it loops on `sandcastle wait` and acts, instead of watching.

## Why

Investigation of the Bina and inviteNGO runs (2026-12-01): `park()` was terminal, so a parked blocker stalled its dependents forever. Top stall causes were agent OAuth expiry, idle-timeout kills while jest/tsc ran silently under CPU load, an idle Orchestrator Agent, engine bugs and infra flakes. On hub#540 roughly 50 of 58 stalled hours were spent waiting on decisions a machine could make.

## Decisions

- **Recovery policy** per `FailureKind` (`src/engine/recovery.ts`): retries, backoff, an adjustment (`commit-leftovers`, `lower-cap` for 30m, `none`), then `doctor` or `park`. A run budget (default 4 × items) bounds retry storms; holds do not consume it. `recovery.enabled=false` restores the old behaviour.
- **Doctor** (opus, headless, read-only) runs once per (item, failure kind) for `unfixable`, `rework-limit`, `transient-exhausted`, `merge-failed`, `empty-stage` and exhausted retries. It answers with a JSON verdict carrying `risk` and `why`: `retry`, `retry-with-brief`, `split`, `apply-default`, `merge-infra-only` or `escalate`. Risk `high`/`critical` turns `split`, `apply-default` and `merge-infra-only` into a `high-risk` escalation. An invalid or failed verdict parks with gate `budget-exhausted`.
- **Human gates** are typed (`decision`, `credentials`, `vendor-or-secret`, `budget-exhausted`, `high-risk`). Only a gated park pushes a notification. Notifications go through the dashboard, labels and the existing web push only (no ntfy or Telegram).
- **Liveness**: a container that is silent but CPU-busy is not idle. The Bash tool timeout is separate from the idle timeout. A per-stage wall clock is the hard stop.
- **Agent auth**: `CLAUDE_CODE_OAUTH_TOKEN` (`claude setup-token`) is the default, `ANTHROPIC_API_KEY` is also supported. Preflight warns when only the host login is available. `POST /api/secrets/reload` re-reads `.env.orchestrator`.
- **Persistence** stays in GitHub and files: park, recovery and doctor comment sentinels rebuild counters on crash-resume. The lock and registry record `bootTime`, so entries from before a reboot are stale.
- **Spikes** carry `## Default if unanswered` and optionally `default_after`. The global `spikeDefaultAfterHours` is the fallback. When a held spike's deadline passes, the engine applies the stated default itself (a hub comment, `ready-for-agent`) without a Doctor call: the decision is already written down.
- **Boot autostart** (`sandcastle service install`) resumes live runs at logon and starts Docker Desktop if it is down. Each control plane records its in-flight runs in `<stateDir>/.live-runs.json`; a run that settles leaves it.

## Considered Options

- Keeping recovery in the Orchestrator Agent: it dies on reboot, shares the weekly quota and asks the Operator instead of acting.
- External notifiers (ntfy, Telegram): rejected by the Operator. The dashboard and web push are enough once only real gates alert.
- A Doctor for every failure: costly and slow. Mechanical failures have deterministic policies.

## Consequences

- `Engine` gains `recover()`, a recovery ledger and the `recovery` and `doctor` wait reasons. Every automatic action leaves a feed line and a hub comment sentinel.
- The `sandcastle-run` skill loops on `sandcastle wait` and acts, then reports.
