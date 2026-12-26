# XPP for Google ADK

Thin Python callback adapter for Google Agent Development Kit (`LlmAgent`, `BaseAgent`, and `LoopAgent`), written against [ADK's official callbacks docs](https://adk.dev/callbacks/types-of-callbacks/).

## Install

1. Start the shared XPP UI and deadline timer:
   ```bash
   node ../core/bin/xpp.mjs ui --open
   ```

2. Attach `XppCallbacks` to your `LlmAgent`:
   ```python
   from google.adk.agents import LlmAgent
   from xpp_callbacks import XppCallbacks

   xpp = XppCallbacks(
       auto_ui=True,  # ensures http://127.0.0.1:7420 is running
       handoff_evidence={
           "researcher": {
               "expect": "Write output.json",
               "deadline": "15m",
               "file": "output.json",
           }
       },
   )

   worker = LlmAgent(
       name="researcher",
       model="gemini-2.5-flash",
       instruction="Complete the assigned task.",
       before_agent_callback=xpp.before_agent_callback,
       after_model_callback=xpp.after_model_callback,
       after_agent_callback=xpp.after_agent_callback,
       before_tool_callback=xpp.before_tool_callback,
   )
   ```

## How it works

- **`before_agent_callback` / `before_tool_callback`**: records promises using the promiser's static `handoff_evidence` config (never from worker replies) and stores the shared UI URL in `callback_context.state["xpp_ui_url"]`.
- **`after_model_callback`**: when the model produces a final reply without function calls, checks stored evidence.
  - If evidence passes, closes the promise as `kept` and returns `None` so the reply passes through untouched.
  - If evidence fails, replaces the premature "done" `LlmResponse` with a refusal and the shared UI link (`http://127.0.0.1:7420`).
- **Retry loops with `LoopAgent`**: pass `loop_mode=True` and wrap your worker in ADK's `LoopAgent`. `after_agent_callback` sets `callback_context.actions.escalate = True` **only** when all evidence passes.
- **UI**: call `xpp.ensure_ui(open_browser=True)` or pass `auto_ui=True`.

## Limits

- Per ADK's docs, a standalone `LlmAgent`'s `after_agent_callback` cannot re-enter the LLM loop and can only append content rather than alter earlier events.
- Because of that, a standalone `LlmAgent` replaces the unverified final response in `after_model_callback` and breaks the promise for the human UI card; automatic retry turns require wrapping the worker in ADK's `LoopAgent` (`loop_mode=True`).
- Callbacks only run while an ADK runner is active; keep `xpp ui` (or `xpp watch`) running for deadline timers.
- Evidence commands are never accepted from the model's output.

## Test

```bash
python3 test_callbacks.py
```
