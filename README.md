# X Promises Protocol (XPP)

You hand off a task. You still have to ask if it’s moving, stuck or really done.

![An agent promises a table booking by 6 PM. Tangled threads settle, then form a check when booking.pdf arrives at 5:42 PM.](assets/filament.webp)

With XPP, one agent promises another a result by a set time. While work is on track, you hear nothing. If something goes wrong or the agent needs you, it asks one question.

The work comes back with proof. Saying “done” isn’t enough.

## Try it

Copy [the prompt](PROMPT.md) into your coding agent, or [run the local demo](docs/details.md#command-line) with [Node.js](https://nodejs.org) 20 or newer.

**Adapters:** [Claude Code](claude-code) · [Codex](codex) · [Pi](pi) · [LangChain](langchain) · [Google ADK](google-adk)

**Limits:** an early version that catches a false "done", not a hostile agent. [What has and has not been tested](docs/details.md).

**Prior art:** [Promise Theory](https://markburgess.org/promises.html) by Mark Burgess, Winograd and Flores' [Language/Action Perspective](https://en.wikipedia.org/wiki/Language/action_perspective), and [Mentu's Commitment Protocol](https://github.com/mentu-ai/commitment-protocol).

[Spec](SPEC.md) · [MIT licence](LICENSE)
