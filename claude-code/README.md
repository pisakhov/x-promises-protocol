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
  - On first failure (`stop_hook_active: false`), exits with code **`2`** and writes what was promised and the failing evidence to `stderr`, blocking Claude Code from finishing so it can fix the gap.
  - If it still fails on the retry (`stop_hook_active: true`), marks the promise `broken` (`evidence_failed`) and points to the shared UI card so the agent does not loop forever.
  - When evidence passes, closes the promise as `kept` silently.
  - Subagents run in the background, so the lead can stop while a worker is still busy. `Stop` skips promises whose worker is listed as running in `background_tasks`; the worker's own `SubagentStop` checks them.
- **`PreToolUse` (optional)**: if you add a `PreToolUse` matcher for `Agent|Task` and set `XPP_HANDOFF_CMD` or `XPP_HANDOFF_FILE` in the parent environment, the hook records the promise automatically at handoff. Evidence is never read from a worker's reply. The worker name is the call's `subagent_type`, or `general-purpose` when it has none.

## Limits

- `SubagentStart` does not include custom evidence rules, so the promiser must record promises via `xpp promise` (or parent env vars on `PreToolUse`).
- Claude Code's internal helper subagents can fire `SubagentStop` with an empty `agent_type`; the hook ignores events that do not match an open promise.
- Hooks only run while Claude Code is running; keep `xpp ui` (or `xpp watch`) running for deadline timers.
- A worker is matched by agent type. Workers of the same type running at once share a name, so each is checked against all of that name's open promises.
- A top-level `Stop` with `XPP_WORKER` unset checks every open promise in the store. If you install the hooks for all projects, give each project its own `XPP_STORE`.

## Tested in real Claude Code

Claude Code **2.1.358**, print mode (`claude -p`), model `claude-haiku-5-5`, hooks in a throwaway project's own `.claude/settings.json` (loaded with `--setting-sources project`), `XPP_STORE` set to a temporary file.

| Run | Evidence | What happened |
| --- | --- | --- |
| Session finishes without its evidence | `test -s hello.txt` | `Stop` refused with exit `2`, Claude wrote the file, the next `Stop` passed: `kept` |
| Evidence can never pass | `false` | Refused once, then `broken` (`evidence_failed`). The hook started the UI (`XPP_AUTO_UI=1`), which showed the card |
| Subagent handoff (custom agent) | `XPP_HANDOFF_FILE` | Recorded by `PreToolUse`, lead stopped silently while the worker ran, `SubagentStop` refused, the worker wrote the file: `kept` |
| Handoff with no `subagent_type` | `XPP_HANDOFF_FILE` | Recorded as `general-purpose`, refused, then `kept` |

The runs found two problems, both fixed: the refusal did not say what had been promised, and a running background worker's promise was checked when the lead stopped.

Not run in the real tool: interactive mode, foreground subagents, `XPP_HANDOFF_CMD`, `XPP_WORKER`, several workers at once, `late` deadlines, `stuck`/`question` cards, and the card's buttons.

## Test (simulated hook stdin)

Repeatable and free: it feeds the hook the same event shapes without a model.

```bash
node --test test.mjs
```
