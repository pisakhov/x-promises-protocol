import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";

export function defaultStorePath() {
  if (process.env.XPP_STORE) {
    return path.resolve(process.env.XPP_STORE);
  }
  return path.join(os.homedir(), ".xpp", "promises.json");
}

function emptyDb() {
  return { version: 1, promises: [] };
}

export function readDb(storePath = defaultStorePath()) {
  try {
    const raw = fs.readFileSync(storePath, "utf8");
    const parsed = JSON.parse(raw);
    if (!parsed || !Array.isArray(parsed.promises)) {
      return emptyDb();
    }
    return { version: 1, promises: parsed.promises };
  } catch (err) {
    if (err && err.code === "ENOENT") {
      return emptyDb();
    }
    throw err;
  }
}

export function writeDb(db, storePath = defaultStorePath()) {
  const dir = path.dirname(storePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = path.join(
    dir,
    `.${path.basename(storePath)}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`,
  );
  const payload = JSON.stringify({ version: 1, promises: db.promises }, null, 2) + "\n";
  fs.writeFileSync(tmpPath, payload, { encoding: "utf8", mode: 0o600 });
  fs.renameSync(tmpPath, storePath);
}

export function updateDb(mutator, storePath = defaultStorePath()) {
  const db = readDb(storePath);
  const result = mutator(db);
  writeDb(db, storePath);
  return result;
}
