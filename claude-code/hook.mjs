#!/usr/bin/env node
/**
 * Thin Claude Code hook adapter for XPP (X Promises Protocol).
 * Handles: SessionStart, PreToolUse (Agent/Task), SubagentStart, SubagentStop, Stop.
 *
 * Security rule: evidence commands are NEVER read from worker replies or hook payloads.
 * Only promises previously recorded by the promiser in the local XPP store are evaluated.
 */
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  checkPromise,
  createPromise,
  defaultStorePath,
  listPromises,
} from "../core/src/index.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const XPP_BIN = path.resolve(__dirname, "../core/bin/xpp.mjs");
const UI_PORT = Number(process.env.XPP_PORT || 7420);
const UI_URL = `http://127.0.0.1:${UI_PORT}`;

function readStdin() {
  return new Promise((resolve) => {
    let data = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk) => (data += chunk));
    process.stdin.on("end", () => {
      try {
        resolve(data.trim() ? JSON.parse(data) : {});
      } catch {
        resolve({});
      }
    });
  });
}

function maybeEnsureUi() {
  if (process.env.XPP_AUTO_UI === "1") {
    spawnSync(process.execPath, [XPP_BIN, "ui", "--ensure", "--port", String(UI_PORT)], {
      stdio: "ignore",
      env: process.env,
    });
  }
}

function matchingOpenPromises(payload, storePath) {
  // Claude Code runs subagents in the background: the lead can stop while a worker is still
  // working. That promise is on track, and the worker's own SubagentStop checks it.
  const inFlight = new Set(
    payload.hook_event_name === "Stop"
      ? (payload.background_tasks || [])
          .filter((t) => t.status === "running")
          .flatMap((t) => [t.id, t.agent_type])
      : [],
  );
  const open = listPromises({ state: "open", storePath }).filter((p) => !inFlight.has(p.to));
  if (open.length === 0) return [];

  // XPP_WORKER names the session itself, not the subagents it starts
  const keys = [
    payload.agent_id,
    payload.agent_type,
    payload.hook_event_name === "Stop" ? process.env.XPP_WORKER : undefined,
  ].filter((v) => typeof v === "string" && v.trim());

  if (keys.length > 0) {
    const exact = open.filter((p) => keys.includes(p.to));
    if (exact.length > 0) return exact;
  }

  // On top-level Stop (not an internal unnamed subagent), gate open promises if XPP_WORKER is unset
  if (payload.hook_event_name === "Stop" && !process.env.XPP_WORKER) {
    return open;
  }

  return [];
}

async function main() {
  const payload = await readStdin();
  const event = payload.hook_event_name || process.argv[2] || "";
  const storePath = defaultStorePath();

  if (event === "SessionStart") {
    maybeEnsureUi();
    const open = listPromises({ state: "open", storePath });
    const broken = listPromises({ state: "broken", storePath });
    console.log(
      JSON.stringify({
        hookSpecificOutput: {
          hookEventName: "SessionStart",
          additionalContext: `XPP active (${open.length} open, ${broken.length} broken). Shared UI: ${UI_URL}`,
        },
      }),
    );
    return;
  }

  // Optional handoff capture: records a promise ONLY when the promiser configured evidence via env
  if (event === "PreToolUse" && (payload.tool_name === "Agent" || payload.tool_name === "Task")) {
    const cmd = process.env.XPP_HANDOFF_CMD;
    const file = process.env.XPP_HANDOFF_FILE;
    if (cmd || file) {
      const cwd = payload.cwd || process.cwd();
      const evidence = [];
      if (cmd) evidence.push({ kind: "command", cmd, cwd });
      if (file) evidence.push({ kind: "file_exists", path: file, cwd });
      // Must equal the agent_type that SubagentStop reports for this worker
      const worker = payload.tool_input?.subagent_type || "general-purpose";
      const expect =
        payload.tool_input?.description ||
        process.env.XPP_HANDOFF_EXPECT ||
        "Complete delegated subagent task";
      createPromise(
        {
          from: process.env.XPP_PROMISER || "claude-code",
          to: worker,
          expect,
          deadline: process.env.XPP_HANDOFF_DEADLINE || "15m",
          evidence,
        },
        { storePath },
      );
      maybeEnsureUi();
    }
    return;
  }

  if (event === "SubagentStart") {
    const active = matchingOpenPromises(payload, storePath);
    if (active.length === 0) return;
    const summary = active.map((p) => `${p.id}: "${p.expect}" (due ${p.deadline})`).join("; ");
    console.log(
      JSON.stringify({
        hookSpecificOutput: {
          hookEventName: "SubagentStart",
          additionalContext: `Active XPP promise(s): ${summary}. Evidence is checked before you stop. UI: ${UI_URL}`,
        },
      }),
    );
    return;
  }

  if (event === "SubagentStop" || event === "Stop") {
    const active = matchingOpenPromises(payload, storePath);
    if (active.length === 0) return;

    const alreadyRetried = Boolean(payload.stop_hook_active);
    const failures = [];

    for (const p of active) {
      // First refusal keeps the promise open so the worker can fix it; second refusal breaks it for the human card
      const res = checkPromise(p.id, { soft: !alreadyRetried, storePath });
      if (!res.ok) {
        const detail = res.check.results
          .filter((r) => !r.ok)
          .map((r) => r.summary)
          .join("; ");
        failures.push(`${p.id} "${p.expect}" (${detail})`);
      }
    }

    if (failures.length === 0) {
      // Silence means on track / kept
      return;
    }

    maybeEnsureUi();

    if (!alreadyRetried) {
      // Exit code 2 blocks Claude Code / subagent from stopping and feeds stderr back to the model
      console.error(
        `XPP refused "done" — missing evidence: ${failures.join(" | ")}. Fix and verify before finishing. UI: ${UI_URL}`,
      );
      process.exit(2);
    }

    // Already continued once and evidence still fails -> broken card is now in the UI; let stop finish cleanly
    console.log(
      JSON.stringify({
        systemMessage: `XPP promise broke after retry: ${failures.join(" | ")}. Review one card at ${UI_URL}`,
      }),
    );
  }
}

main().catch((err) => {
  console.error(`xpp claude-code hook error: ${err.message}`);
  process.exit(1);
});
