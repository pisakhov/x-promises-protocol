# XPP for LangChain

Thin Python `AgentMiddleware` adapter for LangChain v1's `create_agent`, following the [official LangChain middleware docs](https://docs.langchain.com/oss/python/langchain/middleware/custom).

## Install

1. Start the shared XPP UI and deadline timer:
   ```bash
   node ../core/bin/xpp.mjs ui --open
   ```

2. Attach `XppMiddleware` to your agent:
   ```python
   from langchain.agents import create_agent
   from xpp_middleware import XppMiddleware

   xpp = XppMiddleware(
       worker="analyst",
       auto_ui=True,  # ensures http://127.0.0.1:7420 is running
       handoff_evidence={
           "delegate_analyst": {
               "to": "analyst",
               "expect": "Write report.md and pass pytest",
               "deadline": "15m",
               "cmd": "pytest -q",
           }
       },
   )

   agent = create_agent(
       model="...",
       tools=[...],
       middleware=[xpp],
   )
   ```

## How it works

- **`wrap_tool_call`**: when a configured handoff tool runs, records a promise using the promiser's static `handoff_evidence` map (never from worker replies). You can also call `xpp.record_promise(...)` directly.
- **`after_model`** (`@hook_config(can_jump_to=["model"])`): when the model returns a final message (no tool calls), checks stored evidence.
  - If evidence passes, closes the promise as `kept` and lets the agent finish silently.
  - If evidence fails and retries remain, appends a feedback message with the shared UI link (`http://127.0.0.1:7420`) and returns `jump_to: "model"` to refuse "done".
  - Once `max_retries` is reached, marks the promise `broken` so the human sees one card in the shared UI.
- **UI**: call `xpp.ensure_ui(open_browser=True)` or pass `auto_ui=True`.

## Limits

- In LangChain, `after_agent` runs after the graph has already exited, so refusing "done" must happen in `after_model` via `jump_to="model"`.
- Middleware only runs during `invoke()` / `astream()`; keep `xpp ui` (or `xpp watch`) running for deadline timers.
- Evidence commands are never accepted from the model's output.

## Test

```bash
python3 test_middleware.py
```
