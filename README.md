# X Promises Protocol (XPP)

Agents make promises to each other, and a promise only counts when there is proof.

![The XPP screen in three moments. On track: agents wait in line with their due times. Broke: one card asks one question, because booking.pdf is missing. Kept: the promise is closed with its proof.](assets/story.png)

## How it works

1. One agent asks another for something, with a deadline and a way to prove it.
2. While it is on track you hear nothing, and "done" alone does not count.
3. If it breaks, you get one card with one question.

## Try it

With [Node.js](https://nodejs.org) 20 or newer, inside a copy of this repo:

```bash
# 1. open the page, and leave this running
node core/bin/xpp.mjs ui --open
# 2. in a second terminal, record a promise
node core/bin/xpp.mjs promise --from me --to agent --expect "Write hello.txt" --file hello.txt
# 3. there is no proof yet, so a card appears
node core/bin/xpp.mjs check --all
```

Create `hello.txt`, press **Check again** on the card, and the promise is kept.

**No install:** copy [the prompt](PROMPT.md) into any coding agent.

**Adapters:** [Claude Code](claude-code) · [Codex](codex) · [Pi](pi) · [LangChain](langchain) · [Google ADK](google-adk)

**Limits:** an early version that catches a false "done", not a hostile agent. [What has and has not been tested](docs/details.md).

**Prior art:** [Promise Theory](https://markburgess.org/promises.html) by Mark Burgess, Winograd and Flores' [Language/Action Perspective](https://en.wikipedia.org/wiki/Language/action_perspective), and [Mentu's Commitment Protocol](https://github.com/mentu-ai/commitment-protocol).

[Spec](SPEC.md) · [MIT licence](LICENSE)
