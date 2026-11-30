#!/usr/bin/env node
/**
 * Production server: static site + APIs (search, recommend, auth, favorites).
 *
 * Env:
 *   PLAYBILL_STATIC — path to dist/ or deployed static root
 *   PLAYBILL_DB     — path to playbill.db (default: repo db/playbill.db)
 *   PLAYBILL_USERS_DB — writable users/favorites db
 *   PLAYBILL_PORT   — listen port (default 8787)
 *   PLAYBILL_HOST   — bind address (default 127.0.0.1)
 *   PLAYBILL_PUBLIC_ORIGIN — absolute site origin for magic links
 *   RESEND_API_KEY / PLAYBILL_MAIL_FROM — optional email
 *   OLLAMA_HOST / OLLAMA_RECOMMEND_MODEL — for GET /api/recommend
 */
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { searchCatalog } from "./search.mjs";
import { recommendCatalog } from "./recommend.mjs";
import {
  handleAuthConsume,
  handleAuthLogout,
  handleAuthMe,
  handleAuthRequest,
  handleFavoriteAdd,
  handleFavoriteRemove,
  handleFavoritesList,
  USERS_DB_PATH,
} from "./auth/index.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const apiOnly = process.argv.includes("--api-only");
const STATIC = process.env.PLAYBILL_STATIC ?? path.join(ROOT, "dist");
const DB_PATH = process.env.PLAYBILL_DB ?? path.join(ROOT, "db/playbill.db");
const PORT = Number(process.env.PLAYBILL_PORT ?? 8787);
const HOST = process.env.PLAYBILL_HOST ?? "127.0.0.1";

let db;
function getDb() {
  if (!db) {
    db = new DatabaseSync(DB_PATH, { readOnly: true });
  }
  return db;
}

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
};

function safePath(urlPath) {
  const decoded = decodeURIComponent(urlPath.split("?")[0]);
  const rel = decoded.replace(/^\//, "") || "index.html";
  const normalized = path.normalize(rel);
  if (normalized.startsWith("..") || path.isAbsolute(normalized)) return null;
  return path.join(STATIC, normalized);
}

function sendJson(res, status, obj, extraHeaders = {}) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    ...extraHeaders,
  });
  res.end(body);
}

function readJsonBody(req, limit = 64_000) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (c) => {
      size += c.length;
      if (size > limit) {
        reject(new Error("body too large"));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => {
      if (!chunks.length) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch (e) {
        reject(e);
      }
    });
    req.on("error", reject);
  });
}

function applyAuthResult(res, result) {
  const headers = {};
  if (result.setCookie) headers["Set-Cookie"] = result.setCookie;
  if (result.redirect) {
    res.writeHead(result.status || 302, { Location: result.redirect, ...headers });
    res.end();
    return;
  }
  sendJson(res, result.status ?? 200, result.json ?? {}, headers);
}

function handleSearch(req, res, url) {
  const q = url.searchParams.get("q") ?? "";
  if (q.length > 120) {
    sendJson(res, 400, { error: "query too long" });
    return;
  }
  const limit = Math.min(Number(url.searchParams.get("limit") ?? 24) || 24, 40);
  try {
    getDb();
  } catch (e) {
    sendJson(res, 503, { error: "database unavailable", detail: String(e.message ?? e) });
    return;
  }
  const hits = searchCatalog(getDb(), q, limit);
  sendJson(res, 200, { hits });
}

function wantsRecommendStream(req, url) {
  if (url.searchParams.get("stream") === "1") return true;
  const accept = String(req.headers.accept ?? "");
  return accept.includes("text/event-stream");
}

function writeSse(res, event, data) {
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

async function handleRecommend(req, res, url) {
  const q = (url.searchParams.get("q") ?? "").trim();
  if (!q) {
    sendJson(res, 400, { error: "missing q" });
    return;
  }
  if (q.length > 240) {
    sendJson(res, 400, { error: "query too long" });
    return;
  }
  const limit = Math.min(Number(url.searchParams.get("limit") ?? 8) || 8, 20);
  const rerank = url.searchParams.get("rerank") === "1";
  const offset = Math.max(0, Number(url.searchParams.get("offset") ?? 0) || 0);
  const excludeIds = String(url.searchParams.get("exclude") ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 200);
  const stream = wantsRecommendStream(req, url);
  try {
    getDb();
  } catch (e) {
    sendJson(res, 503, { error: "database unavailable", detail: String(e.message ?? e) });
    return;
  }

  if (stream) {
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-store",
      Connection: "keep-alive",
    });
    const onStage = (stage, payload = {}) => {
      if (stage === "done") {
        writeSse(res, "done", {
          message: payload.message,
          count: payload.count,
          ...(payload.result ?? {}),
        });
        return;
      }
      writeSse(res, stage, payload);
    };
    try {
      await recommendCatalog(getDb(), q, { limit, rerank, offset, excludeIds, onStage });
    } catch (e) {
      writeSse(res, "error", {
        message: "推荐暂时不可用",
        error: "recommend failed",
        detail: String(e.message ?? e),
      });
    }
    res.end();
    return;
  }

  try {
    const result = await recommendCatalog(getDb(), q, { limit, rerank, offset, excludeIds });
    sendJson(res, 200, result);
  } catch (e) {
    sendJson(res, 502, {
      error: "recommend failed",
      detail: String(e.message ?? e),
    });
  }
}

function serveStatic(req, res, urlPath) {
  let filePath = safePath(urlPath);
  if (!filePath) {
    res.writeHead(400);
    res.end("bad path");
    return;
  }
  if (urlPath.endsWith("/") || !path.extname(filePath)) {
    const asDir = path.join(filePath, "index.html");
    if (fs.existsSync(asDir)) filePath = asDir;
    else if (fs.existsSync(filePath + ".html")) filePath = filePath + ".html";
    else if (fs.existsSync(path.join(filePath, "index.html"))) filePath = path.join(filePath, "index.html");
  }
  if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
    res.writeHead(404);
    res.end("not found");
    return;
  }
  const ext = path.extname(filePath).toLowerCase();
  res.writeHead(200, {
    "Content-Type": MIME[ext] ?? "application/octet-stream",
    "Cache-Control": ext === ".html" ? "no-cache" : "public, max-age=86400",
  });
  fs.createReadStream(filePath).pipe(res);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);

  if (req.method === "OPTIONS" && url.pathname.startsWith("/api/")) {
    res.writeHead(204, {
      "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
      "Access-Control-Allow-Credentials": "true",
    });
    res.end();
    return;
  }

  try {
    if (req.method === "GET" && url.pathname === "/api/search") {
      handleSearch(req, res, url);
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/recommend") {
      await handleRecommend(req, res, url);
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/health") {
      sendJson(res, 200, { ok: true, usersDb: USERS_DB_PATH });
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/auth/request") {
      const body = await readJsonBody(req);
      applyAuthResult(res, await handleAuthRequest(req, body));
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/auth/consume") {
      const token = url.searchParams.get("token") ?? "";
      const next = url.searchParams.get("next") || "/recommend/";
      applyAuthResult(res, handleAuthConsume(token, next));
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/auth/logout") {
      applyAuthResult(res, handleAuthLogout(req));
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/auth/me") {
      applyAuthResult(res, handleAuthMe(req));
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/favorites") {
      applyAuthResult(res, handleFavoritesList(req));
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/favorites") {
      const body = await readJsonBody(req);
      applyAuthResult(res, handleFavoriteAdd(req, body));
      return;
    }

    if (req.method === "DELETE" && url.pathname.startsWith("/api/favorites/")) {
      const workId = decodeURIComponent(url.pathname.slice("/api/favorites/".length));
      applyAuthResult(res, handleFavoriteRemove(req, workId));
      return;
    }
  } catch (e) {
    sendJson(res, 500, { error: "server error", detail: String(e.message ?? e) });
    return;
  }

  if (apiOnly) {
    res.writeHead(404);
    res.end("not found");
    return;
  }

  if (req.method !== "GET" && req.method !== "HEAD") {
    res.writeHead(405);
    res.end();
    return;
  }

  serveStatic(req, res, url.pathname);
});

server.listen(PORT, HOST, () => {
  const mode = apiOnly ? "api-only" : "static+api";
  console.log(`playbill-serve [${mode}] http://${HOST}:${PORT}/`);
  console.log(`  static: ${STATIC}`);
  console.log(`  db:     ${DB_PATH}`);
  console.log(`  users:  ${USERS_DB_PATH}`);
});
