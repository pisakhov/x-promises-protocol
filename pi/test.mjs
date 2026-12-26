import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import xppExtension from "./xpp-extension.mjs";
import { createPromise, getPromise } from "../core/src/index.mjs";

function createMockPi() {
  const handlers = new Map();
  const commands = new Map();
  const status = new Map();
  const notifications = [];

  const api = {
    on(event, handler) {
      handlers.set(event, handler);
    },
    registerCommand(name, opts) {
      commands.set(name, opts);
    },
  };

  const ctx = {
    ui: {
      setStatus(key, text) {
        status.set(key, text);
      },
      notify(msg, level) {
        notifications.push({ msg, level });
      },
    },
  };

  return { api, ctx, handlers, commands, status, notifications };
}

test("Pi extension: requests continuation on missing evidence, breaks on retry, keeps when passing", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "xpp-pi-test-"));
  const storePath = path.join(dir, "promises.json");
  const artifact = path.join(dir, "result.json");
  const prevStore = process.env.XPP_STORE;
  const prevWorker = process.env.XPP_WORKER;
  process.env.XPP_STORE = storePath;
  process.env.XPP_WORKER = "pi-worker";

  try {
    const p = createPromise(
      {
        from: "lead",
        to: "pi-worker",
        expect: "Generate result.json",
        deadline: "10m",
        evidence: [{ kind: "file_exists", path: artifact }],
      },
      { storePath },
    );

    const mock = createMockPi();
    xppExtension(mock.api);

    // 1. session_start sets status bar with shared UI URL
    await mock.handlers.get("session_start")({}, mock.ctx);
    assert.match(mock.status.get("xpp"), /1 open/);
    assert.match(mock.status.get("xpp"), /127\.0\.0\.1:7420/);

    // 2. First agent_before_settle with missing evidence -> continue: true
    const first = await mock.handlers.get("agent_before_settle")({ entries: [] }, mock.ctx);
    assert.equal(first.continue, true);
    assert.equal(first.entries.length, 1);
    assert.equal(first.entries[0].customType, "xpp-check");
    assert.equal(getPromise(p.id, { storePath }).state, "open");

    // 3. Second agent_before_settle still missing -> breaks promise + warning notification with UI link
    const second = await mock.handlers.get("agent_before_settle")({ entries: [] }, mock.ctx);
    assert.equal(second, undefined);
    assert.equal(getPromise(p.id, { storePath }).state, "broken");
    assert.equal(mock.notifications.at(-1).level, "warning");
    assert.match(mock.notifications.at(-1).msg, /127\.0\.0\.1:7420/);

    // 4. New promise where artifact exists -> settles quietly and closes as kept
    const p2 = createPromise(
      {
        from: "lead",
        to: "pi-worker",
        expect: "Generate result.json",
        deadline: "10m",
        evidence: [{ kind: "file_exists", path: artifact }],
      },
      { storePath },
    );
    fs.writeFileSync(artifact, "{}\n");

    const kept = await mock.handlers.get("agent_before_settle")({ entries: [] }, mock.ctx);
    assert.equal(kept, undefined);
    assert.equal(getPromise(p2.id, { storePath }).state, "kept");
    assert.match(mock.status.get("xpp"), /broken|quiet/);

    // 5. /xpp status command works and surfaces UI link
    await mock.commands.get("xpp").handler("status", mock.ctx);
    assert.match(mock.notifications.at(-1).msg, /127\.0\.0\.1:7420/);
  } finally {
    if (prevStore === undefined) delete process.env.XPP_STORE;
    else process.env.XPP_STORE = prevStore;
    if (prevWorker === undefined) delete process.env.XPP_WORKER;
    else process.env.XPP_WORKER = prevWorker;
  }
});
