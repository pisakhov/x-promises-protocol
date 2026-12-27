# X Promises Protocol (XPP)

A small local protocol for agent-to-agent handoffs.

**Use it without this code:** copy [`PROMPT.md`](./PROMPT.md) into any coding agent or harness.

When one agent hands work to another, it records a **promise**: who does it, the expected result, a deadline, and the evidence that proves it is done.

- **Silence means on track.** No progress spam while work is in flight.
- **Evidence closes the promise.** A worker claiming "done" is not enough; a promise becomes `kept` only when its stored evidence passes.
- **One card when something breaks.** If a promise is late, evidence fails, or the worker is stuck or has a question, one local web page shows one card with one question.

See [`SPEC.md`](./SPEC.md) for the one-page protocol specification.

![XPP shared local UI showing one broken promise card](./assets/ui-broken.png)

## 1-minute quick start

Requires Node.js >= 20 (zero npm dependencies).

```bash
# 1. Start the shared local UI and deadline timer (binds to 127.0.0.1 only)
node core/bin/xpp.mjs ui --open

# 2. Record a promise from the promiser side
node core/bin/xpp.mjs promise \
  --from lead --to coder \
  --expect "Write hello.txt and pass check" \
  --deadline 10m \
  --file hello.txt \
  --cmd "test -s hello.txt"

# 3. Check evidence (fails until hello.txt exists and is non-empty)
node core/bin/xpp.mjs check --to coder

# 4. Satisfy the evidence and check again -> closes as kept
echo "hello" > hello.txt
node core/bin/xpp.mjs check --to coder
```

## Integrations

Each folder contains a thin adapter, install steps, and a runnable end-to-end check. No MCP server is used. Every integration points to or opens the same localhost UI (`http://127.0.0.1:7420`).

| Integration | Hook / Extension | Refuses "done" when evidence fails? | What was tested |
| --- | --- | --- | --- |
| [`claude-code/`](./claude-code) | `SessionStart`, `SubagentStart`, `SubagentStop`, `Stop` | Yes (exit code `2` + `stderr` on first failure; breaks for UI card on retry) | **Real Claude Code 2.1.358**, print mode, Haiku: refused then kept, broken after one retry, subagent handoff ([details](./claude-code#tested-in-real-claude-code)). Also simulated (`node --test claude-code/test.mjs`) |
| [`codex/`](./codex) | `SessionStart`, `SubagentStart`, `SubagentStop`, `Stop` | Yes, via continuation (`{"decision":"block","reason":"..."}` sends a continuation prompt; breaks on retry) | **Real Codex CLI 0.179.0**, `codex exec`, `gpt-6-luna`: refused then kept, broken after one retry, subagent handoff ([details](./codex#tested-in-real-codex)). Also simulated (`node --test codex/test.mjs`) |
| [`pi/`](./pi) | `ExtensionAPI` (`session_start`, `agent_before_settle`, `/xpp`) | Yes (`agent_before_settle` returns `continue: true` on first failure; breaks + notifies on retry) | Simulated `ExtensionAPI` harness (`node --test pi/test.mjs`) |
| [`langchain/`](./langchain) | `AgentMiddleware` (`wrap_tool_call`, `after_model`) | Yes (`after_model` returns `jump_to: "model"` until `max_retries`, then breaks for UI card) | Simulated + real `langchain` `create_agent` with a fake chat model (`python3 langchain/test_middleware.py`) |
| [`google-adk/`](./google-adk) | `before_agent_callback`, `after_model_callback`, `after_agent_callback`, `before_tool_callback` | Partial: standalone `LlmAgent` replaces the reply and breaks the promise; retry loops require `LoopAgent` (`loop_mode=True`) | Simulated + real `google-adk` `LlmAgent` & `LoopAgent` with a fake `BaseLlm` (`python3 google-adk/test_callbacks.py`) |

Only the Claude Code and Codex folders were run against real models. Every other test is simulated or uses a fake model.

## Core & tests

```bash
node --test core/test/core.test.mjs
node --test claude-code/test.mjs
node --test codex/test.mjs
node --test pi/test.mjs
python3 langchain/test_middleware.py
python3 google-adk/test_callbacks.py
```

## Security & limits

- **Evidence commands run locally with your user permissions.** Accept evidence only from whoever creates the promise (`from`), never from a worker's reply or stop-hook output. Evidence on an existing promise is immutable.
- **The store is a plain file.** An agent with shell access could edit it. XPP catches a false "done"; it does not stop a hostile agent.
- **Localhost only.** The UI server refuses to bind to anything other than `127.0.0.1` / `localhost` / `::1`.
- **Hooks do not run while idle.** Keep `xpp ui` or `xpp watch` running so the core deadline timer can catch late promises even when no agent hook fires.
- **Small v0.1 scope.** Local JSON storage (`~/.xpp/promises.json` or `$XPP_STORE`) and two evidence kinds (`command`, `file_exists`). See each integration's README for tool-specific constraints.

## Prior art

XPP builds on older, much deeper work:

- [Promise Theory](https://markburgess.org/promises.html) by Mark Burgess — autonomous agents cooperating through voluntary, verifiable promises rather than top-down commands.
- *The Coordinator* and the [Language/Action Perspective](https://en.wikipedia.org/wiki/Language/action_perspective) by Terry Winograd and Fernando Flores — modeling work as explicit commitments (requests, promises, completion).
- [Mentu's Commitment Protocol](https://github.com/mentu-ai/commitment-protocol) — closing agent commitments against concrete evidence rather than assertions.

## License

MIT — see [`LICENSE`](./LICENSE).
