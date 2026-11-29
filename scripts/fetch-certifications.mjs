#!/usr/bin/env node
/**
 * Backfill work_certifications from TMDB (movie release_dates / TV content_ratings).
 *
 * Usage:
 *   npm run certifications                  # listed works missing certs
 *   npm run certifications -- --all         # every work with tmdb_id
 *   npm run certifications -- --force       # refresh even if rows exist
 *   npm run certifications -- --list oscar-best-picture
 *   npm run certifications -- tmdb-m-862
 */
import { openDb, exportDb, cachedJson, tx } from "./lib/db.mjs";
import {
  certificationsFromTmdbMovie,
  certificationsFromTmdbTv,
} from "./lib/parental.mjs";

const token = process.env.TMDB_API_READ_ACCESS_TOKEN;
if (!token) throw new Error("TMDB_API_READ_ACCESS_TOKEN missing; put it in .env");

const args = process.argv.slice(2);
const force = args.includes("--force");
const all = args.includes("--all");
const listIdx = args.indexOf("--list");
const listId = listIdx >= 0 ? args[listIdx + 1] : null;
const only = new Set(args.filter((a) => !a.startsWith("--") && a !== listId));

function tmdb(path, params = {}) {
  const url = new URL(`https://api.themoviedb.org/3${path}`);
  for (const [k, v] of Object.entries(params)) if (v != null) url.searchParams.set(k, v);
  const key = url.pathname.replace("/3/", "") + url.search;
  return cachedJson("tmdb", key, url, {
    headers: { Authorization: `Bearer ${token}`, accept: "application/json" },
    gap: 40,
    maxAgeDays: force ? 0 : Infinity,
  });
}

const db = openDb();
const day = new Date().toISOString().slice(0, 10);

let works = db
  .prepare(
    `SELECT w.id, w.kind, w.tmdb_id, w.tmdb_type, w.zh, w.en
     FROM works w
     WHERE w.tmdb_id IS NOT NULL
     ORDER BY w.id`,
  )
  .all();

if (only.size) {
  works = works.filter((w) => only.has(w.id) || only.has(String(w.tmdb_id)));
} else if (listId) {
  const ids = new Set(
    db.prepare("SELECT work_id FROM list_entries WHERE list_id = ?").all(listId).map((r) => r.work_id),
  );
  works = works.filter((w) => ids.has(w.id));
} else if (!all) {
  const listed = new Set(
    db.prepare("SELECT DISTINCT work_id FROM list_entries").all().map((r) => r.work_id),
  );
  works = works.filter((w) => listed.has(w.id));
}

if (!force) {
  const have = new Set(
    db.prepare("SELECT DISTINCT work_id FROM work_certifications").all().map((r) => r.work_id),
  );
  works = works.filter((w) => !have.has(w.id));
}

const del = db.prepare("DELETE FROM work_certifications WHERE work_id = ? AND source = 'tmdb'");
const ins = db.prepare(
  `INSERT OR REPLACE INTO work_certifications
    (work_id, country, certification, meaning_zh, meaning_en, age_approx, descriptors, note, release_type, source, fetched_at)
   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'tmdb', ?)`,
);

let ok = 0;
let empty = 0;
let fail = 0;

console.log(`certifications: ${works.length} works to fetch (force=${force}, all=${all}, list=${listId ?? "-"})`);

for (const w of works) {
  const type = w.tmdb_type === "tv" || w.kind === "tv" ? "tv" : "movie";
  try {
    const path =
      type === "tv"
        ? `/tv/${w.tmdb_id}/content_ratings`
        : `/movie/${w.tmdb_id}/release_dates`;
    const payload = await tmdb(path);
    const rows =
      type === "tv" ? certificationsFromTmdbTv(payload) : certificationsFromTmdbMovie(payload);

    tx(db, () => {
      del.run(w.id);
      for (const r of rows) {
        ins.run(
          w.id,
          r.country,
          r.certification,
          r.meaning_zh,
          r.meaning_en,
          r.age_approx,
          r.descriptors,
          r.note,
          r.release_type,
          day,
        );
      }
    });

    if (rows.length) {
      ok++;
      if (ok <= 5 || ok % 200 === 0) {
        const sample = rows
          .slice(0, 4)
          .map((r) => `${r.country}:${r.certification}`)
          .join(" ");
        console.log(`+ ${w.id} ${(w.zh || w.en).slice(0, 24)} · ${sample}`);
      }
    } else {
      empty++;
    }
  } catch (e) {
    fail++;
    console.error(`! ${w.id} ${e.message ?? e}`);
  }
}

exportDb(db);
console.log(`done: ${ok} with certs, ${empty} empty, ${fail} failed, day=${day}`);
