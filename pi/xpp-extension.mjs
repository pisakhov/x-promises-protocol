/**
 * Thin Pi extension for XPP (X Promises Protocol).
 * Matches Pi's ExtensionAPI (https://github.com/badlogic/pi-mono/blob/main/packages/coding-agent/docs/extensions.md).
 *
 * Uses:
 * - session_start: shows XPP status + shared UI URL in the status bar.
 * - agent_before_settle: checks stored promiser-defined evidence before Pi settles;
 *   returns { entries, continue: true } on first failure to refuse "done", and marks
 *   the promise broken + notifies with the UI URL if it still fails after retry.
 * - /xpp command: opens/ensures the shared local UI or shows status.
 *
 * Security rule: evidence commands are NEVER read from the worker's assistant output.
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

export default function xppExtension(pi) {
  const port = Number(process.env.XPP_PORT || 7420);
  const uiUrl = `http://127.0.0.1:${port}`;
  const workerName = process.env.XPP_WORKER || "";
  const retriedIds = new Set();

  function getStorePath() {
    return defaultStorePath();
  }

  function ensureUi(open = false) {
    const args = [XPP_BIN, "ui", "--ensure", "--port", String(port)];
    if (open) args.push("--open");
    spawnSync(process.execPath, args, { stdio: "ignore", env: process.env });
    return uiUrl;
  }

  function updateStatus(ctx) {
    const storePath = getStorePath();
    const open = listPromises({ state: "open", storePath });
    const broken = listPromises({ state: "broken", storePath });
    if (broken.length > 0) {
      ctx.ui?.setStatus?.("xpp", `XPP: ${broken.length} broken — ${uiUrl}`);
    } else if (open.length > 0) {
      ctx.ui?.setStatus?.("xpp", `XPP: ${open.length} open — ${uiUrl}`);
    } else {
      ctx.ui?.setStatus?.("xpp", `XPP: quiet — ${uiUrl}`);
    }
  }

  pi.on("session_start", async (_event, ctx) => {
    if (process.env.XPP_AUTO_UI === "1") ensureUi(false);
    updateStatus(ctx);
  });

  // Final actionable boundary in Pi before settling to idle.
  pi.on("agent_before_settle", async (event, ctx) => {
    const storePath = getStorePath();
    const open = listPromises({
      state: "open",
      to: workerName || undefined,
      storePath,
    });
    if (open.length === 0) {
      updateStatus(ctx);
      return;
    }

    const retryFailures = [];
    const brokenFailures = [];

    for (const p of open) {
      const alreadyRetried = retriedIds.has(p.id);
      const res = checkPromise(p.id, { soft: !alreadyRetried, storePath });
      if (res.ok) {
        retriedIds.delete(p.id);
        continue;
      }
      const detail = res.check.results
        .filter((r) => !r.ok)
        .map((r) => r.summary)
        .join("; ");
      if (!alreadyRetried) {
        retriedIds.add(p.id);
        retryFailures.push(`${p.id} (${detail})`);
      } else {
        retriedIds.delete(p.id);
        brokenFailures.push(`${p.id} (${detail})`);
      }
    }

    updateStatus(ctx);

    if (retryFailures.length > 0) {
      if (process.env.XPP_AUTO_UI === "1") ensureUi(false);
      return {
        entries: [
          ...(event?.entries ?? []),
          {
            type: "custom_message",
            customType: "xpp-check",
            content: `XPP refused "done" — missing evidence: ${retryFailures.join(" | ")}. Fix and verify before finishing. Shared UI: ${uiUrl}`,
            display: false,
          },
        ],
        continue: true,
      };
    }

    if (brokenFailures.length > 0) {
      if (process.env.XPP_AUTO_UI === "1") ensureUi(false);
      ctx.ui?.notify?.(
        `XPP promise broke: ${brokenFailures.join(" | ")}. Review card at ${uiUrl}`,
        "warning",
      );
    }
  });

  // Human-invoked command to open the shared UI or inspect status.
  pi.registerCommand("xpp", {
    description: "Open the shared XPP UI or check promise status",
    handler: async (args, ctx) => {
      const sub = (args || "").trim();
      if (sub === "open" || sub === "") {
        const url = ensureUi(sub === "open");
        updateStatus(ctx);
        ctx.ui?.notify?.(`XPP UI: ${url}`, "info");
        return;
      }
      const storePath = getStorePath();
      const open = listPromises({ state: "open", storePath });
      const broken = listPromises({ state: "broken", storePath });
      updateStatus(ctx);
      ctx.ui?.notify?.(
        `XPP: ${open.length} open, ${broken.length} broken — ${uiUrl}`,
        broken.length > 0 ? "warning" : "info",
      );
    },
  });
}
