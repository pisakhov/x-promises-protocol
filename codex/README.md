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

4. Record promises from the promiser side before delegating. For a subagent, `--to` must be its `agent_type`; one spawned without a role is `default`:
   ```bash
   node ../core/bin/xpp.mjs promise \
     --from coordinator --to default \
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
- Codex's `Stop` input does not list running subagents. The hook notes each one from `SubagentStart` until it lets that worker stop (files under `<store>.running/`), and a `Stop` from the same session leaves their promises alone.
- A worker that ends without `SubagentStop` stays noted until the session is resumed, so until then its promise is left to the deadline timer.
- A worker is matched by agent type. Workers of the same type running at once share a name, so each is checked against all of that name's open promises.
- In `codex exec`, a subagent the lead does not wait for is interrupted when the lead finishes. Ask the lead to wait, or the promise stays `open` until it is `late`.

## Tested in real Codex

Codex CLI **0.179.0**, non-interactive `codex exec`, model `gpt-6-luna` at low effort, `--sandbox workspace-write`, hooks in a throwaway `CODEX_HOME/hooks.json` (run with `--dangerously-bypass-hook-trust`), `XPP_STORE` set to a temporary file.

| Run | Evidence | What happened |
| --- | --- | --- |
| Session finishes without its evidence | `test -s hello.txt` | `Stop` answered `decision: "block"`, Codex continued with the reason as a prompt and wrote the file, the next `Stop` passed: `kept` |
| Evidence can never pass | `false` | Blocked once, then `broken` (`evidence_failed`). The hook started the UI (`XPP_AUTO_UI=1`), which showed the card |
| Lead does not wait for its subagent (`--subagents`) | `handoff.txt` exists | The lead's `Stop` came while the worker was running and stayed silent. `codex exec` then interrupted the worker, so no `SubagentStop` fired |
| Lead waits for its subagent (`--subagents`) | `handoff.txt` exists | `SubagentStop` blocked the worker, it wrote the file, the next `SubagentStop` passed: `kept` |

Not run in the real tool: the interactive TUI, trusting the hooks with `/hooks`, `XPP_WORKER`, custom agent roles, several workers at once, `late` deadlines, `stuck`/`question` cards, and the card's buttons.

## Test (simulated hook stdin)

```bash
node --test test.mjs
```
