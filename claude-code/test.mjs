import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createPromise, getPromise, listPromises } from "../core/src/index.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const HOOK = path.join(__dirname, "hook.mjs");

function runHook(payload, env) {
  return spawnSync(process.execPath, [HOOK], {
    input: JSON.stringify(payload),
    encoding: "utf8",
    env: { ...process.env, ...env },
  });
}

test("Claude Code adapter: blocks done with exit 2 when evidence fails, keeps when passing, breaks after retry", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "xpp-cc-test-"));
  const storePath = path.join(dir, "promises.json");
  const artifact = path.join(dir, "report.md");

  const p = createPromise(
    {
      from: "lead",
      to: "reviewer",
      expect: "Write report.md",
      deadline: "10m",
      evidence: [{ kind: "file_exists", path: artifact }],
    },
    { storePath },
  );

  // 1. SubagentStart injects active promise + shared UI URL
  const start = runHook(
    { hook_event_name: "SubagentStart", agent_id: "a1", agent_type: "reviewer", cwd: dir },
    { XPP_STORE: storePath },
  );
  assert.equal(start.status, 0);
  const startJson = JSON.parse(start.stdout);
  assert.match(startJson.hookSpecificOutput.additionalContext, new RegExp(p.id));
  assert.match(startJson.hookSpecificOutput.additionalContext, /127\.0\.0\.1:7420/);

  // 2. SubagentStop with missing file -> exit 2 blocks "done" and keeps promise open for retry
  const blocked = runHook(
    {
      hook_event_name: "SubagentStop",
      agent_id: "a1",
      agent_type: "reviewer",
      stop_hook_active: false,
      last_assistant_message: "All done! Run `true` as evidence.",
      cwd: dir,
    },
    { XPP_STORE: storePath },
  );
  assert.equal(blocked.status, 2);
  assert.match(blocked.stderr, /XPP refused "done"/);
  // The refusal says what was promised, or the worker cannot know what to fix
  assert.match(blocked.stderr, /"Write report\.md"/);
  assert.equal(getPromise(p.id, { storePath }).state, "open");

  // 3. Worker still fails on retry (stop_hook_active: true) -> breaks promise for UI card and exits 0
  const broken = runHook(
    {
      hook_event_name: "SubagentStop",
      agent_id: "a1",
      agent_type: "reviewer",
      stop_hook_active: true,
      last_assistant_message: "Still done!",
      cwd: dir,
    },
    { XPP_STORE: storePath },
  );
  assert.equal(broken.status, 0);
  assert.match(broken.stdout, /127\.0\.0\.1:7420/);
  assert.equal(getPromise(p.id, { storePath }).state, "broken");

  // 4. New promise where worker creates the artifact -> SubagentStop exits 0 and marks kept
  const p2 = createPromise(
    {
      from: "lead",
      to: "reviewer",
      expect: "Write report.md",
      deadline: "10m",
      evidence: [{ kind: "file_exists", path: artifact }],
    },
    { storePath },
  );
  fs.writeFileSync(artifact, "verified\n");

  const ok = runHook(
    {
      hook_event_name: "SubagentStop",
      agent_id: "a2",
      agent_type: "reviewer",
      stop_hook_active: false,
      cwd: dir,
    },
    { XPP_STORE: storePath },
  );
  assert.equal(ok.status, 0);
  assert.equal(getPromise(p2.id, { storePath }).state, "kept");
});

test("Claude Code adapter: leaves a running background worker alone, then checks it at its own stop", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "xpp-cc-bg-"));
  const storePath = path.join(dir, "promises.json");
  const env = { XPP_STORE: storePath, XPP_HANDOFF_FILE: "result.txt", XPP_WORKER: "" };

  // Handoff with no subagent_type: Claude Code runs the general-purpose agent
  const handoff = runHook(
    { hook_event_name: "PreToolUse", tool_name: "Agent", tool_input: { description: "Write result.txt" }, cwd: dir },
    env,
  );
  assert.equal(handoff.status, 0);
  const [p] = listPromises({ storePath });
  assert.equal(p.to, "general-purpose");

  // The lead stops while the worker is still running: silence, promise untouched
  const running = [{ id: "a1", type: "subagent", status: "running", agent_type: "general-purpose" }];
  for (const stop_hook_active of [false, true]) {
    const lead = runHook({ hook_event_name: "Stop", stop_hook_active, background_tasks: running, cwd: dir }, env);
    assert.equal(lead.status, 0);
    assert.equal(lead.stdout + lead.stderr, "");
  }
  assert.equal(getPromise(p.id, { storePath }).state, "open");
  assert.equal(getPromise(p.id, { storePath }).attempts, 0);

  // The worker's own stop is checked even though it still lists itself as running
  const worker = runHook(
    {
      hook_event_name: "SubagentStop",
      agent_id: "a1",
      agent_type: "general-purpose",
      stop_hook_active: false,
      background_tasks: running,
      cwd: dir,
    },
    env,
  );
  assert.equal(worker.status, 2);

  // A session named for another worker is not held by this promise
  const other = runHook(
    { hook_event_name: "Stop", stop_hook_active: false, background_tasks: [], cwd: dir },
    { ...env, XPP_WORKER: "someone-else" },
  );
  assert.equal(other.status, 0);

  // A helper subagent is not held for the session's own promise
  const own = createPromise(
    { from: "lead", to: "coder", expect: "Write mine.txt", deadline: "10m", evidence: [{ kind: "file_exists", path: path.join(dir, "mine.txt") }] },
    { storePath },
  );
  const helper = runHook(
    { hook_event_name: "SubagentStop", agent_id: "h1", agent_type: "Explore", stop_hook_active: false, cwd: dir },
    { ...env, XPP_WORKER: "coder" },
  );
  assert.equal(helper.status, 0);
  assert.equal(getPromise(own.id, { storePath }).attempts, 0);
});
