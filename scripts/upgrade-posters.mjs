#!/usr/bin/env node
/**
 * Re-download posters at a larger TMDB size (default w780).
 *
 *   node --no-warnings --env-file=.env scripts/upgrade-posters.mjs
 *   TMDB_POSTER_SIZE=w780 node --no-warnings --env-file=.env scripts/upgrade-posters.mjs --force
 *   node --no-warnings --env-file=.env scripts/upgrade-posters.mjs --limit 50
 */
import { writeFile, mkdir, stat } from "node:fs/promises";
import path from "node:path";
import { openDb } from "./lib/db.mjs";

const OUT = "public/posters";
const SIZE = process.env.TMDB_POSTER_SIZE || "w780";
const FORCE = process.argv.includes("--force");
const LIMIT = Number(
  (process.argv.find((a) => a.startsWith("--limit=")) || "").split("=")[1] ||
    process.env.POSTER_LIMIT ||
    0,
);
const token = process.env.TMDB_API_READ_ACCESS_TOKEN;
if (!token) throw new Error("TMDB_API_READ_ACCESS_TOKEN missing; put it in .env");

async function tmdb(pathname) {
  const res = await fetch(`https://api.themoviedb.org/3${pathname}`, {
    headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
  });
  if (!res.ok) throw new Error(`tmdb ${res.status} ${pathname}`);
  return res.json();
}

const db = openDb();
await mkdir(OUT, { recursive: true });

const rows = db
  .prepare(
    `SELECT id, tmdb_id, tmdb_type, tmdb_season, poster
     FROM works
     WHERE tmdb_id IS NOT NULL AND tmdb_type IS NOT NULL
     ORDER BY id`,
  )
  .all();

const todo = LIMIT > 0 ? rows.slice(0, LIMIT) : rows;
let done = 0;
let skipped = 0;
let failed = 0;

console.log(`upgrading ${todo.length} posters → ${SIZE}`);

for (const w of todo) {
  const dest = path.join(OUT, `${w.id}.jpg`);
  try {
    if (!FORCE) {
      try {
        const st = await stat(dest);
        // Skip reasonably large files already (w780 often > 40KB)
        if (st.size > 40_000) {
          skipped += 1;
          continue;
        }
      } catch {
        /* missing file — fetch */
      }
    }
    let posterPath = null;
    if (w.tmdb_type === "tv" && w.tmdb_season) {
      const s = await tmdb(`/tv/${w.tmdb_id}/season/${w.tmdb_season}`);
      posterPath = s.poster_path;
    }
    if (!posterPath) {
      const d = await tmdb(`/${w.tmdb_type}/${w.tmdb_id}`);
      posterPath = d.poster_path;
    }
    if (!posterPath) {
      skipped += 1;
      continue;
    }
    const img = await fetch(`https://image.tmdb.org/t/p/${SIZE}${posterPath}`);
    if (!img.ok) throw new Error(`image ${img.status}`);
    await writeFile(dest, Buffer.from(await img.arrayBuffer()));
    if (!w.poster) {
      db.prepare(`UPDATE works SET poster = ? WHERE id = ?`).run(`/posters/${w.id}.jpg`, w.id);
    }
    done += 1;
    if (done % 25 === 0) console.log(`  … ${done} upgraded`);
  } catch (e) {
    failed += 1;
    console.warn(`  fail ${w.id}: ${e.message ?? e}`);
    if (failed > 40) {
      console.error("too many failures — abort");
      break;
    }
  }
}

console.log(`done=${done} skipped=${skipped} failed=${failed}`);
process.exit(failed && !done ? 1 : 0);
