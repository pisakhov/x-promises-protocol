import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

const DEFAULT_TIMEOUT_MS = 60_000;
const MAX_OUTPUT_CHARS = 800;

function trimOutput(text) {
  const clean = (text || "").trim();
  if (clean.length <= MAX_OUTPUT_CHARS) return clean;
  return `${clean.slice(0, MAX_OUTPUT_CHARS)}...`;
}

export function validateEvidenceList(evidence) {
  if (!Array.isArray(evidence) || evidence.length === 0) {
    throw new Error("Promise requires at least one evidence item.");
  }
  return evidence.map((item, idx) => {
    if (!item || typeof item !== "object") {
      throw new Error(`Evidence[${idx}] must be an object.`);
    }
    if (item.kind === "command") {
      if (typeof item.cmd !== "string" || !item.cmd.trim()) {
        throw new Error(`Evidence[${idx}] command requires a non-empty "cmd" string.`);
      }
      const timeoutMs =
        typeof item.timeout_ms === "number" && item.timeout_ms > 0
          ? Math.floor(item.timeout_ms)
          : DEFAULT_TIMEOUT_MS;
      return {
        kind: "command",
        cmd: item.cmd.trim(),
        cwd: typeof item.cwd === "string" && item.cwd.trim() ? path.resolve(item.cwd) : process.cwd(),
        timeout_ms: timeoutMs,
      };
    }
    if (item.kind === "file_exists") {
      if (typeof item.path !== "string" || !item.path.trim()) {
        throw new Error(`Evidence[${idx}] file_exists requires a non-empty "path" string.`);
      }
      return {
        kind: "file_exists",
        path: item.path.trim(),
        cwd: typeof item.cwd === "string" && item.cwd.trim() ? path.resolve(item.cwd) : process.cwd(),
      };
    }
    throw new Error(`Unsupported evidence kind: ${String(item.kind)}`);
  });
}

export function runEvidenceItem(item) {
  if (item.kind === "file_exists") {
    const resolved = path.isAbsolute(item.path)
      ? item.path
      : path.resolve(item.cwd || process.cwd(), item.path);
    const exists = fs.existsSync(resolved);
    return {
      kind: "file_exists",
      target: item.path,
      ok: exists,
      summary: exists ? `File exists: ${item.path}` : `Missing file: ${item.path}`,
    };
  }

  if (item.kind === "command") {
    const res = spawnSync(item.cmd, {
      cwd: item.cwd || process.cwd(),
      shell: true,
      encoding: "utf8",
      timeout: item.timeout_ms || DEFAULT_TIMEOUT_MS,
      maxBuffer: 1024 * 1024,
    });

    if (res.error) {
      const timedOut = res.error.code === "ETIMEDOUT";
      return {
        kind: "command",
        target: item.cmd,
        ok: false,
        exit_code: null,
        summary: timedOut
          ? `Command timed out after ${item.timeout_ms || DEFAULT_TIMEOUT_MS}ms`
          : `Command error: ${res.error.message}`,
      };
    }

    const ok = res.status === 0;
    const output = trimOutput(res.stderr || res.stdout);
    return {
      kind: "command",
      target: item.cmd,
      ok,
      exit_code: res.status,
      summary: ok
        ? `Exited 0: ${item.cmd}`
        : `Exited ${res.status}: ${item.cmd}${output ? ` — ${output}` : ""}`,
    };
  }

  return {
    kind: String(item.kind),
    target: "",
    ok: false,
    summary: `Unknown evidence kind: ${String(item.kind)}`,
  };
}

export function runEvidence(evidence) {
  const results = evidence.map(runEvidenceItem);
  return {
    checked_at: new Date().toISOString(),
    ok: results.length > 0 && results.every((r) => r.ok),
    results,
  };
}
