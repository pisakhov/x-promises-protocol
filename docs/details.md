# XPP details

The short version is in the [README](../README.md). The rules are in the [spec](../SPEC.md).

[Claude Code](../claude-code) · [Codex](../codex) · [Pi](../pi) · [LangChain](../langchain) · [Google ADK](../google-adk)

## What has been tested

Each folder has a thin adapter, install steps and a runnable check. No MCP server is used, and every adapter points to the same local page (`http://127.0.0.1:7420`).

| Adapter | Hook or extension | Refuses "done" without proof? | What was tested |
| --- | --- | --- | --- |
| [Claude Code](../claude-code) | `SessionStart`, `SubagentStart`, `SubagentStop`, `Stop` | Yes (exit code `2` and `stderr` on the first failure; breaks for a card on the retry) | **Real Claude Code 2.1.358**, print mode, Haiku: refused then kept, broken after one retry, subagent handoff ([details](../claude-code#tested-in-real-claude-code)). Also simulated (`node --test claude-code/test.mjs`) |
| [Codex](../codex) | `SessionStart`, `SubagentStart`, `SubagentStop`, `Stop` | Yes, by continuation (`{"decision":"block","reason":"..."}` sends a continuation prompt; breaks on the retry) | **Real Codex CLI 0.179.0**, `codex exec`, `gpt-6-luna`: refused then kept, broken after one retry, subagent handoff ([details](../codex#tested-in-real-codex)). Also simulated (`node --test codex/test.mjs`) |
| [Pi](../pi) | `ExtensionAPI` (`session_start`, `agent_before_settle`, `/xpp`) | Yes (`agent_before_settle` returns `continue: true` on the first failure; breaks and notifies on the retry) | Simulated `ExtensionAPI` harness (`node --test pi/test.mjs`) |
| [LangChain](../langchain) | `AgentMiddleware` (`wrap_tool_call`, `after_model`) | Yes (`after_model` returns `jump_to: "model"` until `max_retries`, then breaks for a card) | Simulated, plus real `langchain` `create_agent` with a fake chat model (`python3 langchain/test_middleware.py`) |
| [Google ADK](../google-adk) | `before_agent_callback`, `after_model_callback`, `after_agent_callback`, `before_tool_callback` | Partly: a standalone `LlmAgent` replaces the reply and breaks the promise; retries need a `LoopAgent` (`loop_mode=True`) | Simulated, plus real `google-adk` `LlmAgent` and `LoopAgent` with a fake `BaseLlm` (`python3 google-adk/test_callbacks.py`) |

Only the Claude Code and Codex adapters were run against real models. Every other test is simulated or uses a fake model.

## Command line

Needs Node.js 20 or newer, with no npm dependencies.

```bash
# start the local page and the deadline timer (127.0.0.1 only)
node core/bin/xpp.mjs ui --open

# record a promise: the one who asks sets the proof
node core/bin/xpp.mjs promise \
  --from lead --to coder \
  --expect "Write hello.txt and pass the check" \
  --deadline 10m \
  --file hello.txt \
  --cmd "test -s hello.txt"

# the worker may quietly record a step using the ID printed above
node core/bin/xpp.mjs activity "YOUR_PROMISE_ID" --text "Writing the greeting"

# check the proof; it closes as kept only when every check passes
node core/bin/xpp.mjs check --to coder
```

`node core/bin/xpp.mjs help` lists the rest.

## Run the tests

```bash
node --test core/test/core.test.mjs
node --test claude-code/test.mjs
node --test codex/test.mjs
node --test pi/test.mjs
python3 langchain/test_middleware.py
python3 google-adk/test_callbacks.py
```

## Security and limits

- **Proof commands run on your machine with your permissions.** Accept them only from whoever makes the promise (`from`), never from a worker's reply or stop-hook output. The proof of an existing promise cannot be changed.
- **The store is a plain file.** An agent with shell access could edit it. XPP catches a false "done"; it does not stop a hostile agent.
- **Localhost only.** The page refuses to bind to anything other than `127.0.0.1`, `localhost` or `::1`.
- **Hooks do not run while idle.** Keep `xpp ui` or `xpp watch` running so the deadline timer can catch late promises.
- **Small v0.1 scope.** Local JSON storage (`~/.xpp/promises.json` or `$XPP_STORE`) and two kinds of proof (`command`, `file_exists`). Each adapter's README has its own limits.

## Prior art

[Promise Theory](https://markburgess.org/promises.html) by Mark Burgess, Winograd and Flores' [Language/Action Perspective](https://en.wikipedia.org/wiki/Language/action_perspective), and [Mentu's Commitment Protocol](https://github.com/mentu-ai/commitment-protocol).
