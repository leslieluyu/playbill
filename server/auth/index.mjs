/**
 * Magic-link auth + favorites over a writable users DB.
 */
import crypto from "node:crypto";
import { getUsersDb, USERS_DB_PATH } from "./db.mjs";
import { sendMagicLinkEmail } from "./mail.mjs";

const SESSION_DAYS = 60;
const LOGIN_MINUTES = 15;
const COOKIE = "playbill_session";

function nowIso() {
  return new Date().toISOString();
}

function plusMinutes(mins) {
  return new Date(Date.now() + mins * 60_000).toISOString();
}

function plusDays(days) {
  return new Date(Date.now() + days * 86_400_000).toISOString();
}

function randomToken() {
  return crypto.randomBytes(32).toString("base64url");
}

function normalizeEmail(email) {
  return String(email ?? "")
    .trim()
    .toLowerCase();
}

function validEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

export function parseCookies(req) {
  const raw = String(req.headers.cookie ?? "");
  /** @type {Record<string, string>} */
  const out = {};
  for (const part of raw.split(";")) {
    const i = part.indexOf("=");
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    const v = part.slice(i + 1).trim();
    if (k) out[k] = decodeURIComponent(v);
  }
  return out;
}

export function sessionCookieHeader(token, { clear = false } = {}) {
  if (clear) {
    return `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
  }
  const maxAge = SESSION_DAYS * 86400;
  const secure = process.env.PLAYBILL_COOKIE_SECURE === "1" ? "; Secure" : "";
  return `${COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`;
}

export function getSessionUser(req) {
  const token = parseCookies(req)[COOKIE];
  if (!token) return null;
  const db = getUsersDb();
  const row = db
    .prepare(
      `SELECT s.token, s.expires_at, u.id AS user_id, u.email
       FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.token = ?`,
    )
    .get(token);
  if (!row) return null;
  if (row.expires_at < nowIso()) {
    db.prepare(`DELETE FROM sessions WHERE token = ?`).run(token);
    return null;
  }
  return { id: row.user_id, email: row.email, session: row.token };
}

function ensureUser(db, email) {
  const existing = db.prepare(`SELECT id, email FROM users WHERE email = ?`).get(email);
  if (existing) return existing;
  const info = db
    .prepare(`INSERT INTO users (email, created_at) VALUES (?, ?)`)
    .run(email, nowIso());
  return { id: Number(info.lastInsertRowid), email };
}

function publicOrigin(req) {
  const env = process.env.PLAYBILL_PUBLIC_ORIGIN;
  if (env) return env.replace(/\/$/, "");
  const host = req.headers["x-forwarded-host"] || req.headers.host || "localhost";
  const proto = req.headers["x-forwarded-proto"] || "http";
  return `${proto}://${host}`;
}

export async function handleAuthRequest(req, body) {
  const email = normalizeEmail(body?.email);
  if (!validEmail(email)) return { status: 400, json: { error: "invalid email" } };

  const db = getUsersDb();
  const user = ensureUser(db, email);
  const token = randomToken();
  db.prepare(
    `INSERT INTO login_tokens (token, user_id, email, created_at, expires_at)
     VALUES (?, ?, ?, ?, ?)`,
  ).run(token, user.id, email, nowIso(), plusMinutes(LOGIN_MINUTES));

  const link = `${publicOrigin(req)}/api/auth/consume?token=${encodeURIComponent(token)}`;
  const sent = await sendMagicLinkEmail({ to: email, link });
  return {
    status: 200,
    json: {
      ok: true,
      via: sent.via,
      // Dev convenience: only echo link when logging locally
      ...(sent.via === "log" ? { devLink: link } : {}),
    },
  };
}

export function handleAuthConsume(token, nextPath = "/recommend/") {
  const db = getUsersDb();
  const row = db
    .prepare(
      `SELECT token, user_id, email, expires_at, used_at FROM login_tokens WHERE token = ?`,
    )
    .get(token);
  if (!row || row.used_at || row.expires_at < nowIso()) {
    return { status: 400, redirect: `${nextPath}?login=expired` };
  }
  db.prepare(`UPDATE login_tokens SET used_at = ? WHERE token = ?`).run(nowIso(), token);
  db.prepare(`UPDATE users SET last_login = ? WHERE id = ?`).run(nowIso(), row.user_id);

  const session = randomToken();
  db.prepare(
    `INSERT INTO sessions (token, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)`,
  ).run(session, row.user_id, nowIso(), plusDays(SESSION_DAYS));

  const safeNext = String(nextPath || "/recommend/").startsWith("/")
    ? nextPath
    : "/recommend/";
  return {
    status: 302,
    redirect: `${safeNext}${safeNext.includes("?") ? "&" : "?"}login=ok`,
    setCookie: sessionCookieHeader(session),
  };
}

export function handleAuthLogout(req) {
  const user = getSessionUser(req);
  if (user?.session) {
    getUsersDb().prepare(`DELETE FROM sessions WHERE token = ?`).run(user.session);
  }
  return { status: 200, json: { ok: true }, setCookie: sessionCookieHeader("", { clear: true }) };
}

export function handleAuthMe(req) {
  const user = getSessionUser(req);
  if (!user) return { status: 200, json: { user: null } };
  return { status: 200, json: { user: { id: user.id, email: user.email } } };
}

export function handleFavoritesList(req) {
  const user = getSessionUser(req);
  if (!user) return { status: 401, json: { error: "login required" } };
  const rows = getUsersDb()
    .prepare(
      `SELECT work_id, created_at FROM favorites WHERE user_id = ? ORDER BY created_at DESC`,
    )
    .all(user.id);
  return {
    status: 200,
    json: { items: rows.map((r) => ({ workId: r.work_id, createdAt: r.created_at })) },
  };
}

export function handleFavoriteAdd(req, body) {
  const user = getSessionUser(req);
  if (!user) return { status: 401, json: { error: "login required" } };
  const workId = String(body?.workId ?? "").trim();
  if (!workId || workId.length > 80) return { status: 400, json: { error: "bad workId" } };
  getUsersDb()
    .prepare(
      `INSERT INTO favorites (user_id, work_id, created_at) VALUES (?, ?, ?)
       ON CONFLICT(user_id, work_id) DO NOTHING`,
    )
    .run(user.id, workId, nowIso());
  return { status: 200, json: { ok: true, workId } };
}

export function handleFavoriteRemove(req, workId) {
  const user = getSessionUser(req);
  if (!user) return { status: 401, json: { error: "login required" } };
  const id = String(workId ?? "").trim();
  if (!id) return { status: 400, json: { error: "bad workId" } };
  getUsersDb()
    .prepare(`DELETE FROM favorites WHERE user_id = ? AND work_id = ?`)
    .run(user.id, id);
  return { status: 200, json: { ok: true, workId: id } };
}

export { COOKIE, USERS_DB_PATH };
