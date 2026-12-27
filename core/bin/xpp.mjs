#!/usr/bin/env node
import http from "node:http";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  reportActivity,
  answerPromise,
  breakPromise,
  cancelPromise,
  checkPromise,
  createPromise,
  defaultStorePath,
  extendPromise,
  getPromise,
  listPromises,
  startServer,
  sweepDeadlines,
} from "../src/index.mjs";

const __filename = fileURLToPath(import.meta.url);

function parseArgs(argv) {
  const positionals = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token.startsWith("--")) {
      const key = token.slice(2);
      const next = argv[i + 1];
      if (!next || next.startsWith("--")) {
        flags[key] = true;
      } else {
        if (flags[key] === undefined) {
          flags[key] = next;
        } else if (Array.isArray(flags[key])) {
          flags[key].push(next);
        } else {
          flags[key] = [flags[key], next];
        }
        i++;
      }
    } else {
      positionals.push(token);
    }
  }
  return { positionals, flags };
}

function asArray(val) {
  if (val === undefined || val === true) return [];
  return Array.isArray(val) ? val : [val];
}

function printUsage() {
  console.log(`xpp — X Promises Protocol CLI

Commands:
  xpp promise --from <who> --to <worker> --expect "<result>" --deadline <10m|ISO> [--cmd "<cmd>"] [--file "<path>"] [--cwd <dir>]
  xpp check [<id>] [--to <worker>] [--all] [--soft]
  xpp list [--state open|broken|kept|cancelled] [--to <worker>]
  xpp show <id>
  xpp activity <id> --text "..."
  xpp break <id> --reason <stuck|question|late|evidence_failed> [--detail "..."] [--question "..."]
  xpp extend <id> [--by 10m] [--note "..."]
  xpp answer <id> --text "..."
  xpp cancel <id>
  xpp ui [--port 7420] [--open] [--ensure]
  xpp watch [--interval 1000]

Global flags:
  --store <path>   Override local store path (default: $XPP_STORE or ~/.xpp/promises.json)
  --json           Machine-readable JSON output`);
}

function probeLocalUi(port) {
  return new Promise((resolve) => {
    const req = http.get(`http://127.0.0.1:${port}/api/promises`, { timeout: 600 }, (res) => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    req.on("error", () => resolve(false));
    req.on("timeout", () => {
      req.destroy();
      resolve(false);
    });
  });
}

function openBrowser(url) {
  const cmd =
    process.platform === "darwin"
      ? ["open", [url]]
      : process.platform === "win32"
        ? ["cmd", ["/c", "start", "", url]]
        : ["xdg-open", [url]];
  try {
    const child = spawn(cmd[0], cmd[1], { detached: true, stdio: "ignore" });
    child.unref();
  } catch {
    // Headless environment: URL is still printed to stdout
  }
}

async function ensureUiRunning(port, storePath) {
  const url = `http://127.0.0.1:${port}`;
  if (await probeLocalUi(port)) return url;
  const child = spawn(
    process.execPath,
    [__filename, "ui", "--port", String(port), "--store", storePath],
    {
      detached: true,
      stdio: "ignore",
      env: { ...process.env, XPP_STORE: storePath },
    },
  );
  child.unref();
  for (let i = 0; i < 20; i++) {
    await new Promise((r) => setTimeout(r, 100));
    if (await probeLocalUi(port)) return url;
  }
  return url;
}

function formatRow(p) {
  const tag = p.state === "broken" ? `broken(${p.break_reason})` : p.state;
  return `${p.id}  [${tag}]  ${p.from} -> ${p.to}  "${p.expect}"  due ${p.deadline}`;
}

async function main() {
  const { positionals, flags } = parseArgs(process.argv.slice(2));
  const cmd = positionals[0];
  const storePath = typeof flags.store === "string" ? flags.store : defaultStorePath();
  const asJson = Boolean(flags.json);

  if (!cmd || cmd === "help" || flags.help) {
    printUsage();
    return;
  }

  if (cmd === "promise") {
    const cwd = typeof flags.cwd === "string" ? flags.cwd : process.cwd();
    const evidence = [
      ...asArray(flags.cmd).map((c) => ({ kind: "command", cmd: c, cwd })),
      ...asArray(flags.file).map((f) => ({ kind: "file_exists", path: f, cwd })),
    ];
    const p = createPromise(
      {
        from: flags.from,
        to: flags.to,
        expect: flags.expect,
        deadline: flags.deadline || "15m",
        evidence,
      },
      { storePath },
    );
    if (asJson) {
      console.log(JSON.stringify(p, null, 2));
    } else {
      console.log(`Recorded ${p.id}: ${p.from} -> ${p.to} (due ${p.deadline})`);
    }
    return;
  }

  if (cmd === "check") {
    const id = positionals[1];
    const soft = Boolean(flags.soft);
    let targets = [];
    if (id) {
      targets = [id];
    } else if (typeof flags.to === "string") {
      targets = listPromises({ to: flags.to, storePath })
        .filter((p) => p.state === "open" || p.state === "broken")
        .map((p) => p.id);
    } else if (flags.all) {
      targets = listPromises({ storePath })
        .filter((p) => p.state === "open" || p.state === "broken")
        .map((p) => p.id);
    } else {
      throw new Error("Provide a promise <id>, --to <worker>, or --all.");
    }

    const outcomes = targets.map((targetId) => checkPromise(targetId, { soft, storePath }));
    const allOk = outcomes.every((o) => o.ok);
    if (asJson) {
      console.log(JSON.stringify(id ? outcomes[0] : { ok: allOk, results: outcomes }, null, 2));
    } else if (outcomes.length === 0) {
      console.log("No open promises to check.");
    } else {
      for (const o of outcomes) {
        const mark = o.ok ? "KEPT" : "FAILED";
        const detail = o.check.results.map((r) => r.summary).join("; ");
        console.log(`${mark} ${o.promise.id}: ${detail}`);
      }
    }
    if (!allOk) process.exitCode = 1;
    return;
  }

  if (cmd === "list") {
    const list = listPromises({
      state: typeof flags.state === "string" ? flags.state : undefined,
      to: typeof flags.to === "string" ? flags.to : undefined,
      storePath,
    });
    if (asJson) {
      console.log(JSON.stringify(list, null, 2));
    } else if (list.length === 0) {
      console.log("No promises.");
    } else {
      for (const p of list) console.log(formatRow(p));
    }
    return;
  }

  if (cmd === "show") {
    const id = positionals[1];
    if (!id) throw new Error("Provide a promise <id>.");
    const p = getPromise(id, { storePath });
    if (!p) throw new Error(`Promise not found: ${id}`);
    console.log(JSON.stringify(p, null, 2));
    return;
  }

  if (cmd === "activity") {
    const id = positionals[1];
    if (!id) throw new Error("Provide a promise <id>.");
    const p = reportActivity(id, flags.text, { storePath });
    console.log(asJson ? JSON.stringify(p, null, 2) : `${p.id}  ${p.activity.text}`);
    return;
  }

  if (cmd === "break") {
    const id = positionals[1];
    if (!id) throw new Error("Provide a promise <id>.");
    const p = breakPromise(
      id,
      {
        reason: typeof flags.reason === "string" ? flags.reason : "stuck",
        detail: typeof flags.detail === "string" ? flags.detail : "",
        question: typeof flags.question === "string" ? flags.question : "",
      },
      { storePath },
    );
    if (asJson) console.log(JSON.stringify(p, null, 2));
    else console.log(`BROKEN ${p.id} (${p.break_reason}): ${p.question}`);
    return;
  }

  if (cmd === "extend") {
    const id = positionals[1];
    if (!id) throw new Error("Provide a promise <id>.");
    const p = extendPromise(
      id,
      {
        duration: typeof flags.by === "string" ? flags.by : "10m",
        note: typeof flags.note === "string" ? flags.note : "",
      },
      { storePath },
    );
    if (asJson) console.log(JSON.stringify(p, null, 2));
    else console.log(`EXTENDED ${p.id}: due ${p.deadline}`);
    return;
  }

  if (cmd === "answer") {
    const id = positionals[1];
    if (!id) throw new Error("Provide a promise <id>.");
    const p = answerPromise(id, { answer: flags.text }, { storePath });
    if (asJson) console.log(JSON.stringify(p, null, 2));
    else console.log(`RESUMED ${p.id}: "${p.human_note}"`);
    return;
  }

  if (cmd === "cancel") {
    const id = positionals[1];
    if (!id) throw new Error("Provide a promise <id>.");
    const p = cancelPromise(id, { storePath });
    if (asJson) console.log(JSON.stringify(p, null, 2));
    else console.log(`CANCELLED ${p.id}`);
    return;
  }

  if (cmd === "ui") {
    const port = Number(flags.port || process.env.XPP_PORT || 7420);
    if (flags.ensure) {
      const url = await ensureUiRunning(port, storePath);
      if (flags.open) openBrowser(url);
      console.log(url);
      return;
    }
    const srv = await startServer({ host: "127.0.0.1", port, storePath });
    console.log(`XPP UI running at ${srv.url} (localhost only)`);
    if (flags.open) openBrowser(srv.url);
    return;
  }

  if (cmd === "watch") {
    const intervalMs = Math.max(250, Number(flags.interval || 1000));
    console.log(`Watching XPP deadlines every ${intervalMs}ms (${storePath})`);
    setInterval(() => {
      const broken = sweepDeadlines({ storePath });
      for (const p of broken) {
        console.log(`LATE ${p.id}: ${p.from} -> ${p.to} ("${p.expect}")`);
      }
    }, intervalMs);
    return;
  }

  throw new Error(`Unknown command: ${cmd}`);
}

main().catch((err) => {
  console.error(`xpp: ${err.message}`);
  process.exit(1);
});
