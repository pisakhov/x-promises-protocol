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

test("Codex adapter: returns JSON block continuation when evidence fails, breaks on retry, keeps when passing", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "xpp-codex-test-"));
  const storePath = path.join(dir, "promises.json");
  const outFile = path.join(dir, "build.ok");

  const p = createPromise(
    {
      from: "coordinator",
      to: "coder",
      expect: "Produce build.ok",
      deadline: "10m",
      evidence: [{ kind: "file_exists", path: outFile }],
    },
    { storePath },
  );

  // 1. First Stop with missing evidence -> JSON decision: "block" continuation prompt
  const first = runHook(
    {
      hook_event_name: "Stop",
      turn_id: "t1",
      stop_hook_active: false,
      last_assistant_message: "Finished everything.",
      cwd: dir,
    },
    { XPP_STORE: storePath, XPP_WORKER: "coder" },
  );
  assert.equal(first.status, 0);
  const firstJson = JSON.parse(first.stdout);
  assert.equal(firstJson.decision, "block");
  assert.match(firstJson.reason, /127\.0\.0\.1:7420/);
  assert.match(firstJson.reason, /"Produce build\.ok"/);
  assert.equal(getPromise(p.id, { storePath }).state, "open");

  // 2. Second Stop (already continued) still failing -> breaks promise and returns systemMessage with UI link
  const second = runHook(
    {
      hook_event_name: "Stop",
      turn_id: "t2",
      stop_hook_active: true,
      last_assistant_message: "Still done.",
      cwd: dir,
    },
    { XPP_STORE: storePath, XPP_WORKER: "coder" },
  );
  assert.equal(second.status, 0);
  const secondJson = JSON.parse(second.stdout);
  assert.equal(secondJson.decision, undefined);
  assert.match(secondJson.systemMessage, /127\.0\.0\.1:7420/);
  assert.equal(getPromise(p.id, { storePath }).state, "broken");

  // 3. New promise with evidence present -> SubagentStop closes as kept with empty JSON {}
  const p2 = createPromise(
    {
      from: "coordinator",
      to: "coder",
      expect: "Produce build.ok",
      deadline: "10m",
      evidence: [{ kind: "file_exists", path: outFile }],
    },
    { storePath },
  );
  fs.writeFileSync(outFile, "ok\n");

  const kept = runHook(
    {
      hook_event_name: "SubagentStop",
      agent_id: "sub-1",
      agent_type: "coder",
      turn_id: "t3",
      stop_hook_active: false,
      cwd: dir,
    },
    { XPP_STORE: storePath },
  );
  assert.equal(kept.status, 0);
  assert.deepEqual(JSON.parse(kept.stdout), {});
  assert.equal(getPromise(p2.id, { storePath }).state, "kept");
});
