# XPP for Codex

Thin hook adapter using OpenAI Codex's `SessionStart`, `SubagentStart`, `SubagentStop`, and `Stop` hooks (per [official Codex hooks docs](https://developers.openai.com/codex/hooks)).

## Install

1. Start the shared XPP UI and deadline timer:
   ```bash
   node ../core/bin/xpp.mjs ui --open
   ```
   (Or set `XPP_AUTO_UI=1` so the hook ensures the localhost server is running automatically.)

2. Copy [`hooks.example.json`](./hooks.example.json) to `.codex/hooks.json` (project) or `$CODEX_HOME/hooks.json` (user), updating the path to `codex/hook.mjs`.

3. In Codex CLI, review and trust the hook definition with `/hooks` (Codex skips untrusted local hooks by default).

4. Record promises from the promiser side before delegating:
   ```bash
   node ../core/bin/xpp.mjs promise \
     --from coordinator --to coder \
     --expect "Pass unit tests" --deadline 15m \
     --cmd "npm test"
   ```

## Can Codex block "done"?

**Yes, via continuation.** Per the current Codex hooks docs:
- Both `Stop` and `SubagentStop` accept JSON `{"decision": "block", "reason": "..."}` on stdout (with exit `0`), or exit code `2` with non-empty `stderr`.
- On `Stop`, `decision: "block"` does **not** erase or reject the previous turn — instead, Codex continues the loop by turning `reason` into a new continuation prompt.
- On the first failure (`stop_hook_active: false`), this hook returns `decision: "block"` so Codex gets one turn to satisfy the missing evidence. If it still fails (`stop_hook_active: true`), the hook marks the promise `broken` and prints the shared UI URL (`http://127.0.0.1:7420`) instead of looping forever.

## Limits

- `Stop` ignores `matcher`; if another matching hook returns `continue: false`, that overrides continuation.
- Non-managed local hooks must be trusted via `/hooks` (or `--dangerously-bypass-hook-trust` for vetted automation).
- Local command hooks run only in local Codex (not cloud orchestration).
- Hooks only run while Codex is executing; keep `xpp ui` (or `xpp watch`) running for deadline timers.
- Evidence is never read from `last_assistant_message` or worker replies.

## Test (simulated hook stdin)

```bash
node --test test.mjs
```
