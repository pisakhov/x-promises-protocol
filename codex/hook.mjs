#!/usr/bin/env node
/**
 * Thin OpenAI Codex hook adapter for XPP (X Promises Protocol).
 * Handles: SessionStart, SubagentStart, SubagentStop, Stop.
 *
 * Per Codex hooks docs (https://developers.openai.com/codex/hooks):
 * - Stop and SubagentStop expect JSON on stdout when exiting 0 (plain text is invalid).
 * - Returning {"decision": "block", "reason": "..."} asks Codex to continue with `reason`
 *   as a continuation prompt (it does not erase/reject the turn).
 *
 * Security rule: evidence commands are NEVER read from worker replies or hook payloads.
 */
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  checkPromise,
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
  const open = listPromises({ state: "open", storePath });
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

  if (event === "SubagentStart") {
    const active = matchingOpenPromises(payload, storePath);
    if (active.length === 0) {
      console.log(JSON.stringify({}));
      return;
    }
    const summary = active.map((p) => `${p.id}: "${p.expect}" (due ${p.deadline})`).join("; ");
    console.log(
      JSON.stringify({
        hookSpecificOutput: {
          hookEventName: "SubagentStart",
          additionalContext: `Active XPP promise(s): ${summary}. Evidence is checked before stop. UI: ${UI_URL}`,
        },
      }),
    );
    return;
  }

  if (event === "SubagentStop" || event === "Stop") {
    const active = matchingOpenPromises(payload, storePath);
    if (active.length === 0) {
      console.log(JSON.stringify({}));
      return;
    }

    const alreadyContinued = Boolean(payload.stop_hook_active);
    const failures = [];

    for (const p of active) {
      const res = checkPromise(p.id, { soft: !alreadyContinued, storePath });
      if (!res.ok) {
        const detail = res.check.results
          .filter((r) => !r.ok)
          .map((r) => r.summary)
          .join("; ");
        failures.push(`${p.id} "${p.expect}" (${detail})`);
      }
    }

    if (failures.length === 0) {
      console.log(JSON.stringify({}));
      return;
    }

    maybeEnsureUi();

    if (!alreadyContinued) {
      // Per Codex docs: decision "block" asks Codex to continue with `reason` as the next prompt.
      console.log(
        JSON.stringify({
          decision: "block",
          reason: `XPP evidence check failed: ${failures.join(" | ")}. Fix the missing evidence before stopping. UI: ${UI_URL}`,
        }),
      );
      return;
    }

    // Already continued once and still failing -> promise is now broken in store; show UI link and stop.
    console.log(
      JSON.stringify({
        systemMessage: `XPP promise broke after continuation: ${failures.join(" | ")}. Review card at ${UI_URL}`,
      }),
    );
    return;
  }

  console.log(JSON.stringify({}));
}

main().catch((err) => {
  console.error(`xpp codex hook error: ${err.message}`);
  process.exit(1);
});
