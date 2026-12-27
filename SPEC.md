# X Promises Protocol (XPP) — Specification v0.1

When one agent hands work to another, it records a **promise**: who does it, what is expected, when it is due, and what evidence proves it is done.

**Core rule:** silence means on track. A promise closes as `kept` only when its evidence passes. If a promise breaks, the human sees one card with one question.

---

## 1. Promise Fields

A promise is a single JSON object stored locally:

| Field | Type | Required | Meaning |
| --- | --- | --- | --- |
| `id` | string | yes | Unique promise ID (e.g. `p_9f3a1c2d`). |
| `from` | string | yes | Promiser (the agent or human handing off work). |
| `to` | string | yes | Worker (the agent expected to fulfill the promise). |
| `expect` | string | yes | One-sentence description of the expected result. |
| `deadline` | string | yes | ISO-8601 UTC timestamp by which the work must complete. |
| `evidence` | array | yes | Non-empty list of checks that prove completion. **Immutable once created.** |
| `state` | string | yes | One of `open`, `kept`, `broken`, `cancelled`. |
| `created_at` | string | yes | ISO-8601 UTC creation timestamp. |
| `updated_at` | string | yes | ISO-8601 UTC timestamp of last state change. |
| `closed_at` | string \| null | no | ISO-8601 UTC timestamp when `kept` or `cancelled`. |
| `break_reason` | string \| null | no | When `broken`: `late`, `evidence_failed`, `stuck`, or `question`. |
| `break_detail` | string \| null | no | Short factual detail (e.g. failing command output or worker note). |
| `question` | string \| null | no | The single question shown to the human on the card. |
| `human_note` | string \| null | no | Optional instruction or answer recorded when the human resumes a broken promise. |
| `activity` | object | no | Latest worker report `{text, at}` while open. See below. |
| `attempts` | number | yes | Count of evidence checks run against this promise. |
| `last_check` | object \| null | no | Latest evidence evaluation (`checked_at`, `ok`, `results`). |

---

A worker can quietly replace its activity with `xpp activity <id> --text "Comparing train times"`.
Trim the text (1–240 UTF-16 units) and stamp `at` in UTC on receipt. Only open promises
accept updates. Remove the report on leaving open. It neither changes `updated_at` nor
extends a deadline, counts as proof, or guarantees the worker is still running.

## 2. States and Transitions

```text
          all evidence passes
  open ────────────────────────► kept          (terminal)
   │ ▲
   │ │ human extends deadline / answers question
   ▼ │
 broken ───────────────────────► cancelled     (terminal)
          human cancels
```

- **`open`**: Work is in flight. Nothing interrupts the human.
- **`kept`**: Terminal. Entered **only** when every item in `evidence` passes. A worker claiming "done" is never sufficient.
- **`broken`**: Entered when a promise fails to stay on track (see Section 4). Surfaces one card with one question in the UI.
  - Can return to **`open`** if the human extends the deadline or answers/instructs.
  - Can move directly to **`kept`** if re-checked and all evidence now passes.
  - Can move to **`cancelled`** if the human drops it.
- **`cancelled`**: Terminal. The human decided not to continue the promise.

---

## 3. Evidence Kinds

Start small. Version 0.1 defines two verifiable evidence kinds:

1. **`command`**:
   ```json
   { "kind": "command", "cmd": "npm test", "cwd": "/path/to/repo", "timeout_ms": 60000 }
   ```
   Passes if and only if the command exits with status `0` before `timeout_ms` (default `60000`).

2. **`file_exists`**:
   ```json
   { "kind": "file_exists", "path": "dist/report.json", "cwd": "/path/to/repo" }
   ```
   Passes if and only if the file exists on disk (resolved against `cwd` if relative).

All items in `evidence` must pass for a promise to become `kept`.

---

## 4. What Breaks a Promise

An `open` promise transitions to `broken` for exactly four reasons:

| `break_reason` | Trigger | Default question for the human |
| --- | --- | --- |
| `late` | Current time exceeds `deadline` (detected by the core timer or on next check). | *"Give it more time?"* |
| `evidence_failed` | Worker attempts to finish (or check runs) and one or more evidence checks fail. | *"No proof yet. Check again?"* |
| `stuck` | Worker explicitly reports it cannot proceed. | *"What should it try next?"* |
| `question` | Worker needs a decision from the human before continuing. | The worker's single question. |

A hook that can refuse "done" may give the worker one retry: the promise stays `open` after the refusal and breaks with `evidence_failed` only if the retry still fails.

Deadline timers must live in the core (not inside agent hooks), because hooks only run while an agent is actively executing.

---

## 5. Security Boundary

**Evidence commands run locally on the user's machine with the user's permissions.**

1. **Accept `evidence` only from the promiser (`from`) at creation time.**
2. **Never accept, parse, or execute evidence commands from a worker's reply, tool output, or stop-hook payload.**
3. **Treat `evidence` as immutable after creation.** No adapter, check, or resume operation may add or alter commands on an existing promise.
4. **Bind the local UI server to `127.0.0.1` only.** Do not expose it on `0.0.0.0` or any network interface.
