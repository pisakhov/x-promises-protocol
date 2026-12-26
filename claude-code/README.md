# XPP for Claude Code

Thin hook adapter using Claude Code's `SessionStart`, `SubagentStart`, `SubagentStop`, and `Stop` hooks (per [official Claude Code hooks docs](https://code.claude.com/docs/en/hooks)).

## Install

1. Start the shared XPP UI and deadline timer in a terminal:
   ```bash
   node ../core/bin/xpp.mjs ui --open
   ```
   (Or set `XPP_AUTO_UI=1` in your environment so the hook ensures the localhost server is running automatically.)

2. Copy the hooks block from [`settings.example.json`](./settings.example.json) into `.claude/settings.json` (project) or `~/.claude/settings.json` (user), updating the path to `claude-code/hook.mjs`.

3. Before delegating work, record a promise with the evidence you trust:
   ```bash
   node ../core/bin/xpp.mjs promise \
     --from lead --to reviewer \
     --expect "Fix auth tests" --deadline 15m \
     --cmd "npm test"
   ```

## How it works

- **`SubagentStart`**: injects active promise details and the shared UI link (`http://127.0.0.1:7420`) into the subagent's context.
- **`SubagentStop` / `Stop`**: runs only the stored promiser-defined evidence.
  - On first failure (`stop_hook_active: false`), exits with code **`2`** and writes the failing evidence to `stderr`, blocking Claude Code from finishing so it can fix the gap.
  - If it still fails on the retry (`stop_hook_active: true`), marks the promise `broken` (`evidence_failed`) and points to the shared UI card so the agent does not loop forever.
  - When evidence passes, closes the promise as `kept` silently.
- **`PreToolUse` (optional)**: if you add a `PreToolUse` matcher for `Agent|Task` and set `XPP_HANDOFF_CMD` or `XPP_HANDOFF_FILE` in the parent environment, the hook records the promise automatically at handoff. Evidence is never read from a worker's reply.

## Limits

- `SubagentStart` does not include custom evidence rules, so the promiser must record promises via `xpp promise` (or parent env vars on `PreToolUse`).
- Claude Code's internal helper subagents can fire `SubagentStop` with an empty `agent_type`; the hook ignores events that do not match an open promise.
- Hooks only run while Claude Code is running; keep `xpp ui` (or `xpp watch`) running for deadline timers.

## Test (simulated hook stdin)

```bash
node --test test.mjs
```
