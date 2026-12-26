# XPP for Pi

Thin TypeScript extension using Pi's `ExtensionAPI` (`session_start`, `agent_before_settle`, and `/xpp`), written against [Pi's official extensions documentation](https://github.com/badlogic/pi-mono/blob/main/packages/coding-agent/docs/extensions.md).

## Install

1. Start the shared XPP UI and deadline timer:
   ```bash
   node ../core/bin/xpp.mjs ui --open
   ```
   (Or set `XPP_AUTO_UI=1` so the extension ensures the localhost UI server is running.)

2. Load the extension in Pi:
   ```bash
   pi -e /path/to/x-promises-protocol/pi/xpp-extension.ts
   ```
   Or copy/symlink `xpp-extension.ts` into `.pi/extensions/` in your project.

3. Record promises from the promiser side before delegating:
   ```bash
   node ../core/bin/xpp.mjs promise \
     --from lead --to pi-worker \
     --expect "Generate report" --deadline 15m \
     --file "report.json"
   ```
   Set `XPP_WORKER=pi-worker` if you want this Pi session to gate only promises addressed to `pi-worker`.

## How it works

- **`session_start`**: puts open/broken promise counts and the shared UI URL (`http://127.0.0.1:7420`) in Pi's status line (`ctx.ui.setStatus`).
- **`agent_before_settle`**: Pi's final actionable boundary before going idle.
  - Runs stored promiser-defined evidence checks.
  - On first failure, appends a hidden `custom_message` and returns `{ entries, continue: true }` to refuse settling and give the agent another run.
  - If evidence still fails after the continuation, marks the promise `broken` and sends a warning notification with the shared UI URL.
  - When evidence passes, closes the promise as `kept` and settles quietly.
- **`/xpp`**: slash command to show status or open the shared UI (`/xpp open`).

## Limits

- Pi does not ship a built-in subagent primitive (subagents are added by separate extensions), so this extension gates the active session's open promises at `agent_before_settle`.
- Per Pi's docs, if the human aborts a run (for example with Escape), continuation from `agent_before_settle` is suppressed.
- Evidence commands are never accepted from the model's output.

## Test (simulated Pi ExtensionAPI harness)

```bash
node --test test.mjs
```
