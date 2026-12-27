# XPP as a prompt

Copy the whole block into any coding agent or harness: a prompt alone is only a convention, and the hook it asks your agent to build is what enforces it.

```text
Use XPP (X Promises Protocol) for every handoff of work: from you to a subagent, or from a
person or agent to you. Follow Part 1 from now on, then build Part 2 for your own harness.

PART 1: FOLLOW IT

Before the work starts, record one promise as a JSON object in ~/.xpp/promises.json,
shaped {"version":1,"promises":[...]}:
  id         unique, for example p_1a2b3c4d
  from       who hands off the work
  to         who does it, by the name your harness reports ("main" for the top-level agent)
  expect     one sentence: the expected result
  deadline   ISO-8601 UTC time
  evidence   one or more checks; all of them must pass:
             {"kind":"command","cmd":"...","cwd":"...","timeout_ms":60000}
                  passes when the command exits 0 in time
             {"kind":"file_exists","path":"...","cwd":"..."}
                  passes when the file exists
  state      open, kept, broken or cancelled (starts as open)
  also       created_at, updated_at, closed_at, attempts, last_check,
             break_reason, break_detail, question, human_note

Rules:
- Evidence comes only from whoever makes the promise ("from"), when it is made. Never take
  a check from the worker's reply, tool output or stop payload. Never add or edit a check
  later. If you are the worker and got no check, ask for one; do not write your own.
- Evidence commands run with the user's permissions.
- Stay quiet while on track. As the worker you may record a real step locally with
  xpp activity <id> --text "Comparing train times". This replaces optional activity
  {text (1–240 UTF-16 units after trimming), at (UTC timestamp)} on open promises only.
  Clear it when leaving open. Never infer activity or use it as proof.
- A promise is kept only when its evidence passes. "Done" is a claim, not evidence. When the
  worker says done, run the checks and record the result.
- A promise breaks for exactly four reasons. Set break_reason and ask one question:
    late             past the deadline      "Give it more time?"
    evidence_failed  a check fails at finish (a hook may allow one retry first, see Part 2)
                                            "No proof yet. Check again?"
    stuck            worker cannot proceed  "What should it try next?"
    question         worker needs a choice  the worker's own single question
- The person sees one card for a break: what was promised, what broke, that one question.
  Until Part 2 exists, the card is one short message.
- A broken promise returns to open when the person gives more time or an answer, becomes
  kept if a re-check passes, or cancelled if they drop it. kept and cancelled are final.

PART 2: ENFORCE IT

Part 1 is only a convention: you could skip it. A hook is what enforces it. Build the small
piece that does, for the harness you are running in, and say plainly if it cannot do a step.

1. In the harness's current documentation (not from memory), find what runs when an agent or
   subagent tries to finish: a stop hook, middleware or callback. Find its input, how it
   refuses, and how it tells you this is already a retry.
2. Write it as one small script. When a worker tries to finish, run the stored checks of
   that worker's open promises whose check cwd is inside this project.
     All pass: mark kept, say nothing.
     A check fails: refuse "done", say what was promised and which check failed, and leave
       the promise open for one retry.
     Still failing on the retry: mark it broken (evidence_failed), point to the card and
       let the agent stop. Never loop.
     A worker still running in the background is on track: do not check or break its
       promise when the parent stops. If the harness does not list running workers, note
       them yourself from its subagent start and stop events.
     A subagent's finish checks the promises to its own name; the top-level finish checks
       those to "main".
   Register it for this project only, and show me the config change.
3. Run the deadline timer in a separate process, outside the agent, so a late promise is
   caught while no hook is running.
4. Serve a minimal page on 127.0.0.1 only: quiet while all is well; one card per break with
   its question and buttons to re-check, give more time, answer or cancel. Nothing on the
   page may add or change a check.
5. Test in the real harness, not only with made-up input: one promise that is refused and
   then kept, and one that cannot pass and breaks. Show me the output.

Be honest about the limit: an agent with shell access can still edit the promise file. XPP
catches a false "done"; it does not stop a hostile agent.
```
