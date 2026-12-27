import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defaultStorePath } from "./store.mjs";
import {
  answerPromise,
  cancelPromise,
  checkPromise,
  extendPromise,
  listPromises,
  sweepDeadlines,
} from "./protocol.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const UI_HTML_PATH = path.join(__dirname, "ui.html");
const ALLOWED_HOSTS = new Set(["127.0.0.1", "localhost", "::1"]);

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk;
      if (raw.length > 64 * 1024) {
        reject(new Error("Request body too large"));
      }
    });
    req.on("end", () => {
      if (!raw.trim()) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error("Invalid JSON body"));
      }
    });
    req.on("error", reject);
  });
}

function snapshot(storePath) {
  const promises = listPromises({ storePath });
  const counts = { open: 0, broken: 0, kept: 0, cancelled: 0 };
  for (const p of promises) {
    if (counts[p.state] !== undefined) counts[p.state]++;
  }
  return { promises, counts, now: Date.now() };
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(body);
}

export async function startServer({
  host = "127.0.0.1",
  port = 7420,
  storePath = defaultStorePath(),
  tickMs = 1000,
} = {}) {
  if (!ALLOWED_HOSTS.has(host)) {
    throw new Error(`Refusing to bind to "${host}". XPP UI binds to localhost only (127.0.0.1).`);
  }

  // Inline the fixed local assets once. No asset routes or third-party requests.
  const uiHtml = fs.readFileSync(UI_HTML_PATH, "utf8").replace(
    /@@(manrope\.woff2|(?:track|break|kept)\.webp)@@/g,
    (_, file) => fs.readFileSync(path.join(__dirname, "filament", file), "base64"),
  );
  const clients = new Set();
  let lastSerialized = "";

  function broadcast(force = false) {
    const snap = snapshot(storePath);
    const serialized = JSON.stringify({ promises: snap.promises, counts: snap.counts });
    if (!force && serialized === lastSerialized) return;
    lastSerialized = serialized;
    const payload = `data: ${JSON.stringify(snap)}\n\n`;
    for (const res of clients) {
      try {
        res.write(payload);
      } catch {
        clients.delete(res);
      }
    }
  }

  // Deadline timer owned by core: sweeps overdue promises even when no agent hook is running.
  const timer = setInterval(() => {
    try {
      sweepDeadlines({ storePath });
      broadcast(false);
    } catch {
      // Keep timer alive on transient read errors
    }
  }, tickMs);

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || "/", `http://${host}:${port}`);
      const pathname = url.pathname;

      if (req.method === "GET" && pathname === "/") {
        res.writeHead(200, {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-store",
        });
        res.end(uiHtml);
        return;
      }

      if (req.method === "GET" && pathname === "/api/promises") {
        sendJson(res, 200, snapshot(storePath));
        return;
      }

      if (req.method === "GET" && pathname === "/api/events") {
        res.writeHead(200, {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache",
          Connection: "keep-alive",
        });
        clients.add(res);
        res.write(`data: ${JSON.stringify(snapshot(storePath))}\n\n`);
        req.on("close", () => clients.delete(res));
        return;
      }

      const actionMatch = pathname.match(/^\/api\/promises\/([^/]+)\/(check|extend|answer|cancel)$/);
      if (req.method === "POST" && actionMatch) {
        const id = decodeURIComponent(actionMatch[1]);
        const action = actionMatch[2];
        const body = await readJsonBody(req);

        let result;
        if (action === "check") {
          result = checkPromise(id, { storePath });
        } else if (action === "extend") {
          result = extendPromise(id, { duration: body.duration || "10m", note: body.note }, { storePath });
        } else if (action === "answer") {
          result = answerPromise(id, { answer: body.answer }, { storePath });
        } else if (action === "cancel") {
          result = cancelPromise(id, { storePath });
        }
        broadcast(true);
        sendJson(res, 200, result);
        return;
      }

      sendJson(res, 404, { error: "Not found" });
    } catch (err) {
      sendJson(res, 400, { error: err?.message || "Bad request" });
    }
  });

  return new Promise((resolve, reject) => {
    server.once("error", (err) => {
      clearInterval(timer);
      reject(err);
    });
    server.listen(port, host, () => {
      const addr = server.address();
      const actualPort = typeof addr === "object" && addr ? addr.port : port;
      resolve({
        url: `http://${host}:${actualPort}`,
        port: actualPort,
        host,
        close() {
          clearInterval(timer);
          for (const res of clients) {
            try {
              res.end();
            } catch {}
          }
          clients.clear();
          return new Promise((r) => server.close(() => r()));
        },
      });
    });
  });
}
