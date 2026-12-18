import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import worker from "./src/worker.js";

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || "0.0.0.0";
const KV_DB_PATH = process.env.KV_DB_PATH || "/data/bot-prj-kv.sqlite";

fs.mkdirSync(path.dirname(KV_DB_PATH), { recursive: true });
const sqlite = new DatabaseSync(KV_DB_PATH);
sqlite.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;");
sqlite.exec("CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT NOT NULL, exp INTEGER);");

function createKvAdapter(db) {
  return {
    async get(key, opts) {
      const row = db.prepare("SELECT v, exp FROM kv WHERE k = ?").get(key);
      if (!row) return null;
      if (row.exp && Date.now() >= row.exp) {
        db.prepare("DELETE FROM kv WHERE k = ?").run(key);
        return null;
      }
      const type = typeof opts === "string" ? opts : opts?.type || "text";
      if (type === "json") {
        try { return JSON.parse(row.v); } catch { return null; }
      }
      return row.v;
    },
    async put(key, value, opts = {}) {
      const str = typeof value === "string" ? value : JSON.stringify(value);
      let exp = null;
      if (opts?.expirationTtl) exp = Date.now() + Number(opts.expirationTtl) * 1000;
      else if (opts?.expiration) exp = Number(opts.expiration) * 1000;
      db.prepare("INSERT INTO kv (k, v, exp) VALUES (?, ?, ?) ON CONFLICT(k) DO UPDATE SET v=excluded.v, exp=excluded.exp").run(key, str, exp);
    },
    async delete(key) {
      db.prepare("DELETE FROM kv WHERE k = ?").run(key);
    },
    async list(opts = {}) {
      const prefix = opts?.prefix || "";
      const limit = Number(opts?.limit || 1000);
      const now = Date.now();
      const rows = prefix
        ? db.prepare("SELECT k, exp FROM kv WHERE k LIKE ? AND (exp IS NULL OR exp > ?) LIMIT ?").all(prefix + "%", now, limit)
        : db.prepare("SELECT k, exp FROM kv WHERE exp IS NULL OR exp > ? LIMIT ?").all(now, limit);
      return {
        keys: rows.map((r) => ({ name: r.k, expiration: r.exp ? Math.floor(r.exp / 1000) : undefined })),
        list_complete: true,
        cursor: "",
      };
    },
  };
}

const adminHubBase = (process.env.ADMIN_HUB_URL || "https://admin.aiths.cloud").replace(/\/+$/, "");
const cfAccessClientId = (process.env.CF_ACCESS_CLIENT_ID || "").trim();
const cfAccessClientSecret = (process.env.CF_ACCESS_CLIENT_SECRET || "").trim();

const env = {
  ...process.env,
  BOT_KV: createKvAdapter(sqlite),
  ADMIN_HUB: {
    fetch: (input, init = {}) => {
      const rawUrl = typeof input === "string" ? input : input.url;
      const targetUrl = rawUrl.replace(/^https?:\/\/admin-hub\.internal/i, adminHubBase);
      const headers = new Headers(init.headers || {});
      if (cfAccessClientId && cfAccessClientSecret) {
        headers.set("CF-Access-Client-Id", cfAccessClientId);
        headers.set("CF-Access-Client-Secret", cfAccessClientSecret);
      }
      return fetch(targetUrl, { ...init, headers, redirect: "manual" });
    },
  },
};

const ctx = {
  waitUntil: (p) => Promise.resolve(p).catch((e) => console.error("[waitUntil]", e)),
  passThroughOnException: () => {},
};

// Cron: "0 0 * * *" UTC (07:00 Asia/Ho_Chi_Minh)
const firedCrons = new Set();
setInterval(() => {
  const now = new Date();
  const hh = now.getUTCHours();
  const mm = now.getUTCMinutes();
  const key = `${now.toISOString().slice(0, 10)}-${hh}:${mm}`;
  if (hh === 0 && mm === 0 && !firedCrons.has(key)) {
    firedCrons.add(key);
    if (typeof worker.scheduled === "function") {
      Promise.resolve(worker.scheduled({ cron: "0 0 * * *", scheduledTime: Date.now() }, env, ctx)).catch((e) =>
        console.error("[cron-error]", e)
      );
    }
  }
}, 20_000);

const server = http.createServer(async (req, res) => {
  try {
    const proto = req.headers["x-forwarded-proto"] || "http";
    const host = req.headers.host || `localhost:${PORT}`;
    const url = new URL(req.url || "/", `${proto}://${host}`);
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) {
      if (v === undefined) continue;
      if (Array.isArray(v)) v.forEach((x) => headers.append(k, x));
      else headers.set(k, v);
    }
    const method = req.method || "GET";
    let body;
    if (method !== "GET" && method !== "HEAD") {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      body = chunks.length ? Buffer.concat(chunks) : undefined;
    }
    const webRes = await worker.fetch(new Request(url.toString(), { method, headers, body }), env, ctx);
    const outHeaders = {};
    for (const [k, v] of webRes.headers.entries()) {
      if (k.toLowerCase() !== "set-cookie") outHeaders[k] = v;
    }
    const cookies = typeof webRes.headers.getSetCookie === "function" ? webRes.headers.getSetCookie() : [];
    if (cookies.length) outHeaders["set-cookie"] = cookies;
    res.writeHead(webRes.status, outHeaders);
    if (method === "HEAD" || !webRes.body) return res.end();
    res.end(Buffer.from(await webRes.arrayBuffer()));
  } catch (err) {
    console.error("[bot-prj-error]", err);
    if (!res.headersSent) {
      res.writeHead(500, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ ok: false, error: "Internal Server Error" }));
    }
  }
});

server.listen(PORT, HOST, () => {
  console.log(`[bot-prj] listening on http://${HOST}:${PORT} (kv=${KV_DB_PATH})`);
});

const shutdown = () => server.close(() => { try { sqlite.close(); } catch {} process.exit(0); });
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
