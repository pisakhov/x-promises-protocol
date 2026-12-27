import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  answerPromise,
  breakPromise,
  cancelPromise,
  checkPromise,
  createPromise,
  extendPromise,
  getPromise,
  listPromises,
  reportActivity,
  startServer,
  sweepDeadlines,
} from "../src/index.mjs";

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "xpp-core-test-"));
}

test("promise closes as kept only when all evidence passes", () => {
  const dir = makeTempDir();
  const storePath = path.join(dir, "promises.json");
  const artifact = path.join(dir, "done.txt");

  const p = createPromise(
    {
      from: "lead",
      to: "worker-a",
      expect: "Create done.txt and pass check",
      deadline: "5m",
      evidence: [
        { kind: "file_exists", path: artifact },
        { kind: "command", cmd: "node -e \"process.exit(0)\"", cwd: dir },
      ],
    },
    { storePath },
  );

  // Missing file -> fails and breaks
  const first = checkPromise(p.id, { storePath });
  assert.equal(first.ok, false);
  assert.equal(first.promise.state, "broken");
  assert.equal(first.promise.break_reason, "evidence_failed");

  // File created -> re-check passes and closes as kept
  fs.writeFileSync(artifact, "ok\n");
  const second = checkPromise(p.id, { storePath });
  assert.equal(second.ok, true);
  assert.equal(second.promise.state, "kept");
  assert.ok(second.promise.closed_at);
});

test("soft check records failed attempt without breaking while worker retries", () => {
  const dir = makeTempDir();
  const storePath = path.join(dir, "promises.json");

  const p = createPromise(
    {
      from: "lead",
      to: "worker-b",
      expect: "Pass command check",
      deadline: "5m",
      evidence: [{ kind: "command", cmd: "node -e \"process.exit(1)\"", cwd: dir }],
    },
    { storePath },
  );

  const softRes = checkPromise(p.id, { soft: true, storePath });
  assert.equal(softRes.ok, false);
  assert.equal(softRes.promise.state, "open");
  assert.equal(softRes.promise.attempts, 1);

  const hardRes = checkPromise(p.id, { soft: false, storePath });
  assert.equal(hardRes.ok, false);
  assert.equal(hardRes.promise.state, "broken");
  assert.equal(hardRes.promise.attempts, 2);
});

test("deadline timer marks overdue open promise as broken(late)", () => {
  const dir = makeTempDir();
  const storePath = path.join(dir, "promises.json");
  const t0 = Date.parse("2026-01-01T00:00:00Z");

  const p = createPromise(
    {
      from: "lead",
      to: "worker-c",
      expect: "Finish before deadline",
      deadline: "10s",
      evidence: [{ kind: "file_exists", path: path.join(dir, "nope.txt") }],
    },
    { storePath, nowMs: t0 },
  );

  assert.equal(listPromises({ storePath, nowMs: t0 + 5_000 })[0].state, "open");

  const broken = sweepDeadlines({ storePath, nowMs: t0 + 15_000 });
  assert.equal(broken.length, 1);
  assert.equal(broken[0].id, p.id);
  assert.equal(broken[0].state, "broken");
  assert.equal(broken[0].break_reason, "late");
});

test("stuck/question -> answer resumes open; cancel closes; evidence stays immutable", () => {
  const dir = makeTempDir();
  const storePath = path.join(dir, "promises.json");

  const p = createPromise(
    {
      from: "lead",
      to: "worker-d",
      expect: "Write migration",
      deadline: "10m",
      evidence: [{ kind: "file_exists", path: path.join(dir, "m.sql") }],
    },
    { storePath },
  );
  const originalEvidence = JSON.stringify(p.evidence);

  const asked = breakPromise(
    p.id,
    { reason: "question", question: "Drop the legacy column or keep it?" },
    { storePath },
  );
  assert.equal(asked.state, "broken");
  assert.equal(asked.question, "Drop the legacy column or keep it?");

  const resumed = answerPromise(p.id, { answer: "Keep it nullable." }, { storePath });
  assert.equal(resumed.state, "open");
  assert.equal(resumed.human_note, "Keep it nullable.");
  assert.equal(JSON.stringify(resumed.evidence), originalEvidence);

  const extended = extendPromise(p.id, { duration: "20m" }, { storePath });
  assert.equal(extended.state, "open");

  const cancelled = cancelPromise(p.id, { storePath });
  assert.equal(cancelled.state, "cancelled");
  assert.equal(JSON.stringify(getPromise(p.id, { storePath }).evidence), originalEvidence);
});

test("UI server binds strictly to localhost, runs deadline timer, and serves UI + API", async () => {
  const dir = makeTempDir();
  const storePath = path.join(dir, "promises.json");

  await assert.rejects(
    () => startServer({ host: "0.0.0.0", port: 0, storePath }),
    /localhost only/i,
  );

  const p = createPromise(
    {
      from: "lead",
      to: "worker-e",
      expect: "Quick task",
      deadline: "150ms",
      evidence: [{ kind: "file_exists", path: path.join(dir, "out.txt") }],
    },
    { storePath },
  );

  const srv = await startServer({ host: "127.0.0.1", port: 0, storePath, tickMs: 50 });
  try {
    const htmlRes = await fetch(`${srv.url}/`);
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert.match(html, /XPP/);
    assert.doesNotMatch(html, /@@|https?:\/\//);
    assert.match(html, /data:font\/woff2;base64,d09GMg/);
    assert.match(html, /<svg viewBox="0 0 100 100">/);
    assert.match(html, /<svg class="thread"/);
    assert.doesNotMatch(html, /<img |<script src=|data:image\/webp/);

    // Wait for core server timer to trip the 150ms deadline automatically
    await new Promise((r) => setTimeout(r, 280));
    const listRes = await fetch(`${srv.url}/api/promises`);
    const body = await listRes.json();
    assert.equal(body.counts.broken, 1);
    assert.equal(body.promises[0].id, p.id);
    assert.equal(body.promises[0].break_reason, "late");

    // Human clicks +10 min via API
    const extRes = await fetch(`${srv.url}/api/promises/${p.id}/extend`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ duration: "10m" }),
    });
    assert.equal(extRes.status, 200);
    const after = await (await fetch(`${srv.url}/api/promises`)).json();
    assert.equal(after.counts.open, 1);
    assert.equal(after.counts.broken, 0);
  } finally {
    await srv.close();
  }
});

test("worker activity is optional, timestamped independently and limited to open work", (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const opts = { storePath: path.join(dir, "store.json") };
  const p = createPromise({
    from: "lead", to: "helper", expect: "A list", deadline: "5m",
    evidence: [{ kind: "file_exists", path: "list.txt", cwd: dir }],
  }, opts);
  const cli = fileURLToPath(new URL("../bin/xpp.mjs", import.meta.url));
  const result = JSON.parse(execFileSync(process.execPath, [
    cli, "activity", p.id, "--text", "  Reading  ", "--json", "--store", opts.storePath,
  ]));
  assert.equal(result.activity.text, "Reading");
  for (const text of [" ", true, "x".repeat(241)]) {
    assert.throws(() => reportActivity(p.id, text, opts), /Activity/);
  }
  const nowMs = Date.now();
  reportActivity(p.id, "<script>", { ...opts, nowMs });
  assert.deepEqual(getPromise(p.id, opts), { ...p, activity: { text: "<script>", at: new Date(nowMs).toISOString() } });
  breakPromise(p.id, { reason: "question" }, opts);
  assert.throws(() => reportActivity(p.id, "Reading", opts), /open/);
  assert.equal(answerPromise(p.id, { answer: "Yes" }, opts).activity, undefined);
  reportActivity(p.id, "Reading", opts);
  assert.throws(() => reportActivity(p.id, "Late", { ...opts, nowMs: Date.parse(p.deadline) }), /open/);
  assert.equal(getPromise(p.id, opts).activity, undefined);
  extendPromise(p.id, {}, opts);
  reportActivity(p.id, "Saving", opts);
  fs.writeFileSync(path.join(dir, "list.txt"), "ok");
  assert.equal(checkPromise(p.id, opts).promise.activity, undefined);
  assert.throws(() => reportActivity(p.id, "Reading", opts), /open/);
});
