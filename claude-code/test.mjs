import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createPromise, getPromise } from "../core/src/index.mjs";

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
