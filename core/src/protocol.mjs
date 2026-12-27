import crypto from "node:crypto";
import { defaultStorePath, readDb, updateDb } from "./store.mjs";
import { runEvidence, validateEvidenceList } from "./evidence.mjs";

export const VALID_STATES = new Set(["open", "kept", "broken", "cancelled"]);
export const VALID_BREAK_REASONS = new Set(["late", "evidence_failed", "stuck", "question"]);

const DURATION_RE = /^(\d+(?:\.\d+)?)\s*(ms|s|m|h|d)$/i;

export function parseDeadline(input, nowMs = Date.now()) {
  if (typeof input === "number" && Number.isFinite(input)) {
    return new Date(nowMs + input * 1000).toISOString();
  }
  const str = String(input || "").trim();
  if (!str) {
    throw new Error("Deadline is required (e.g. '10m', '30s', or ISO-8601 timestamp).");
  }
  const match = str.match(DURATION_RE);
  if (match) {
    const value = Number(match[1]);
    const unit = match[2].toLowerCase();
    const mult =
      unit === "ms"
        ? 1
        : unit === "s"
          ? 1_000
          : unit === "m"
            ? 60_000
            : unit === "h"
              ? 3_600_000
              : 86_400_000;
    return new Date(nowMs + Math.round(value * mult)).toISOString();
  }
  const parsed = Date.parse(str);
  if (Number.isNaN(parsed)) {
    throw new Error(`Invalid deadline: "${str}". Use duration like "10m" or ISO-8601 UTC timestamp.`);
  }
  return new Date(parsed).toISOString();
}

function defaultQuestion(reason, detail) {
  switch (reason) {
    case "late":
      return "Give it more time?";
    case "evidence_failed":
      return "No proof yet. Check again?";
    case "stuck":
      return "What should it try next?";
    case "question":
      return detail || "It has a question. What do you say?";
    default:
      return "Resume or cancel?";
  }
}

export function sweepDeadlines({ storePath = defaultStorePath(), nowMs = Date.now() } = {}) {
  const brokenNow = [];
  updateDb((db) => {
    const nowIso = new Date(nowMs).toISOString();
    for (const p of db.promises) {
      if (p.state === "open" && Date.parse(p.deadline) <= nowMs) {
        delete p.activity;
        p.state = "broken";
        p.break_reason = "late";
        p.break_detail = `Deadline passed at ${p.deadline}`;
        p.question = defaultQuestion("late");
        p.updated_at = nowIso;
        brokenNow.push({ ...p });
      }
    }
  }, storePath);
  return brokenNow;
}

export function createPromise(
  { from, to, expect, deadline, evidence },
  { storePath = defaultStorePath(), nowMs = Date.now() } = {},
) {
  if (!from || !String(from).trim()) throw new Error('"from" (promiser) is required.');
  if (!to || !String(to).trim()) throw new Error('"to" (worker) is required.');
  if (!expect || !String(expect).trim()) throw new Error('"expect" (expected result) is required.');

  const normalizedEvidence = validateEvidenceList(evidence);
  const deadlineIso = parseDeadline(deadline, nowMs);
  const nowIso = new Date(nowMs).toISOString();
  const promise = {
    id: `p_${crypto.randomBytes(4).toString("hex")}`,
    from: String(from).trim(),
    to: String(to).trim(),
    expect: String(expect).trim(),
    deadline: deadlineIso,
    evidence: normalizedEvidence,
    state: "open",
    created_at: nowIso,
    updated_at: nowIso,
    closed_at: null,
    break_reason: null,
    break_detail: null,
    question: null,
    human_note: null,
    attempts: 0,
    last_check: null,
  };

  updateDb((db) => {
    db.promises.push(promise);
  }, storePath);

  return promise;
}

export function listPromises({ state, to, storePath = defaultStorePath(), nowMs = Date.now() } = {}) {
  sweepDeadlines({ storePath, nowMs });
  const db = readDb(storePath);
  return db.promises.filter((p) => {
    if (state && p.state !== state) return false;
    if (to && p.to !== to) return false;
    return true;
  });
}

export function getPromise(id, { storePath = defaultStorePath(), nowMs = Date.now() } = {}) {
  sweepDeadlines({ storePath, nowMs });
  const db = readDb(storePath);
  return db.promises.find((p) => p.id === id) || null;
}

/**
 * Check stored evidence for a promise.
 * Security rule: evidence is read ONLY from the persisted promise created by `from`.
 * Caller-supplied evidence is intentionally never accepted here.
 */
export function checkPromise(
  id,
  { soft = false, storePath = defaultStorePath(), nowMs = Date.now() } = {},
) {
  sweepDeadlines({ storePath, nowMs });
  const existing = readDb(storePath).promises.find((p) => p.id === id);
  if (!existing) {
    throw new Error(`Promise not found: ${id}`);
  }
  if (existing.state === "kept") {
    return { promise: existing, ok: true, check: existing.last_check };
  }
  if (existing.state === "cancelled") {
    throw new Error(`Promise ${id} is already cancelled.`);
  }

  // Run immutable evidence outside the file-write step so commands never hold stale db snapshots
  const check = runEvidence(existing.evidence);
  const nowIso = new Date().toISOString();

  const updated = updateDb((db) => {
    const p = db.promises.find((item) => item.id === id);
    if (!p) throw new Error(`Promise not found: ${id}`);
    p.attempts = (p.attempts || 0) + 1;
    p.last_check = check;
    p.updated_at = nowIso;

    if (check.ok) {
      delete p.activity;
      p.state = "kept";
      p.closed_at = nowIso;
      p.break_reason = null;
      p.break_detail = null;
      p.question = null;
    } else if (!soft) {
      const failedSummary = check.results
        .filter((r) => !r.ok)
        .map((r) => r.summary)
        .join("; ");
      delete p.activity;
      p.state = "broken";
      p.break_reason = "evidence_failed";
      p.break_detail = failedSummary || "Evidence check failed";
      p.question = defaultQuestion("evidence_failed", p.break_detail);
    }
    return { ...p };
  }, storePath);

  return { promise: updated, ok: check.ok, check };
}

export function breakPromise(
  id,
  { reason = "stuck", detail = "", question = "" } = {},
  { storePath = defaultStorePath(), nowMs = Date.now() } = {},
) {
  if (!VALID_BREAK_REASONS.has(reason)) {
    throw new Error(`Invalid break reason: ${reason}`);
  }
  const nowIso = new Date(nowMs).toISOString();
  return updateDb((db) => {
    const p = db.promises.find((item) => item.id === id);
    if (!p) throw new Error(`Promise not found: ${id}`);
    if (p.state === "kept" || p.state === "cancelled") {
      throw new Error(`Cannot break terminal promise ${id} (state: ${p.state}).`);
    }
    delete p.activity;
    p.state = "broken";
    p.break_reason = reason;
    p.break_detail = detail ? String(detail).trim() : null;
    p.question = question ? String(question).trim() : defaultQuestion(reason, detail);
    p.updated_at = nowIso;
    return { ...p };
  }, storePath);
}

export function reportActivity(id, text, { storePath = defaultStorePath(), nowMs = Date.now() } = {}) {
  const note = typeof text === "string" && text.trim();
  if (!note || note.length > 240) throw new Error("Activity must be 1–240 characters.");
  sweepDeadlines({ storePath, nowMs });
  return updateDb((db) => {
    const p = db.promises.find((item) => item.id === id);
    if (!p) throw new Error(`Promise not found: ${id}`);
    if (p.state !== "open") throw new Error("Only open promises accept activity.");
    p.activity = { text: note, at: new Date(nowMs).toISOString() };
    return { ...p };
  }, storePath);
}

export function extendPromise(
  id,
  { duration = "10m", note = "" } = {},
  { storePath = defaultStorePath(), nowMs = Date.now() } = {},
) {
  const newDeadline = parseDeadline(duration, nowMs);
  const nowIso = new Date(nowMs).toISOString();
  return updateDb((db) => {
    const p = db.promises.find((item) => item.id === id);
    if (!p) throw new Error(`Promise not found: ${id}`);
    if (p.state === "kept" || p.state === "cancelled") {
      throw new Error(`Cannot extend terminal promise ${id} (state: ${p.state}).`);
    }
    p.state = "open";
    p.deadline = newDeadline;
    p.break_reason = null;
    p.break_detail = null;
    p.question = null;
    if (note && String(note).trim()) {
      p.human_note = String(note).trim();
    }
    p.updated_at = nowIso;
    return { ...p };
  }, storePath);
}

export function answerPromise(
  id,
  { answer, extend = "15m" } = {},
  { storePath = defaultStorePath(), nowMs = Date.now() } = {},
) {
  if (!answer || !String(answer).trim()) {
    throw new Error("An answer or guidance note is required.");
  }
  const nowIso = new Date(nowMs).toISOString();
  return updateDb((db) => {
    const p = db.promises.find((item) => item.id === id);
    if (!p) throw new Error(`Promise not found: ${id}`);
    if (p.state === "kept" || p.state === "cancelled") {
      throw new Error(`Cannot answer terminal promise ${id} (state: ${p.state}).`);
    }
    p.state = "open";
    p.human_note = String(answer).trim();
    p.break_reason = null;
    p.break_detail = null;
    p.question = null;
    if (Date.parse(p.deadline) <= nowMs && extend) {
      p.deadline = parseDeadline(extend, nowMs);
    }
    p.updated_at = nowIso;
    return { ...p };
  }, storePath);
}

export function cancelPromise(id, { storePath = defaultStorePath(), nowMs = Date.now() } = {}) {
  const nowIso = new Date(nowMs).toISOString();
  return updateDb((db) => {
    const p = db.promises.find((item) => item.id === id);
    if (!p) throw new Error(`Promise not found: ${id}`);
    if (p.state === "kept") {
      throw new Error(`Cannot cancel already kept promise ${id}.`);
    }
    delete p.activity;
    p.state = "cancelled";
    p.closed_at = nowIso;
    p.updated_at = nowIso;
    return { ...p };
  }, storePath);
}
