#!/usr/bin/env node
/**
 * Build work_embeddings from editorial plots via Ollama /api/embeddings.
 *
 *   node --no-warnings scripts/build-recommend-embeddings.mjs
 *   OLLAMA_EMBED_MODEL=nomic-embed-text CONCURRENCY=8 node --no-warnings scripts/build-recommend-embeddings.mjs
 *
 * Safe to re-run: skips rows already embedded for the same model unless --force.
 * No artificial delay — keep CPU quiet via host turbo/boost controls if needed.
 */
import { openDb } from "./lib/db.mjs";

const OLLAMA_HOST = process.env.OLLAMA_HOST || "http://127.0.0.1:11434";
const MODEL = process.env.OLLAMA_EMBED_MODEL || "nomic-embed-text";
const FORCE = process.argv.includes("--force");
const LIMIT = Number(process.env.EMBED_LIMIT || 0) || 0;
const CONCURRENCY = Math.max(1, Number(process.env.CONCURRENCY || 6) || 6);
const EMBED_DELAY_MS = Math.max(0, Number(process.env.EMBED_DELAY_MS || 0) || 0);

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function embedText(text) {
  const res = await fetch(`${OLLAMA_HOST}/api/embeddings`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ model: MODEL, prompt: text }),
  });
  if (!res.ok) throw new Error(`ollama embeddings HTTP ${res.status}`);
  const data = await res.json();
  const vec = data?.embedding;
  if (!Array.isArray(vec) || !vec.length) throw new Error("empty embedding");
  return vec;
}

const db = openDb();
db.exec(`
  CREATE TABLE IF NOT EXISTS work_embeddings (
    work_id    TEXT PRIMARY KEY REFERENCES works(id) ON DELETE CASCADE,
    model      TEXT NOT NULL,
    dims       INTEGER NOT NULL,
    embedding  TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
`);

const rows = db
  .prepare(
    `SELECT w.id, w.zh, w.en, e.plot, e.plot_en,
            (SELECT group_concat(g.name_zh, ' ') FROM work_genres g WHERE g.work_id = w.id) AS genres
     FROM works w
     LEFT JOIN editorial e ON e.work_id = w.id
     WHERE length(COALESCE(e.plot, e.plot_en, '')) > 20
     ORDER BY w.id`,
  )
  .all();

const existing = new Set(
  db
    .prepare(`SELECT work_id FROM work_embeddings WHERE model = ?`)
    .all(MODEL)
    .map((r) => r.work_id),
);

const upsert = db.prepare(
  `INSERT INTO work_embeddings (work_id, model, dims, embedding, updated_at)
   VALUES (?, ?, ?, ?, ?)
   ON CONFLICT(work_id) DO UPDATE SET
     model=excluded.model, dims=excluded.dims, embedding=excluded.embedding, updated_at=excluded.updated_at`,
);

const todoAll = LIMIT > 0 ? rows.slice(0, LIMIT) : rows;
const queue = FORCE ? todoAll : todoAll.filter((r) => !existing.has(r.id));
const skipped = todoAll.length - queue.length;

let done = 0;
let failed = 0;
let stop = false;
const started = Date.now();

console.log(
  `embedding ${queue.length} remaining / ${todoAll.length} total with ${MODEL} (concurrency=${CONCURRENCY}, delay=${EMBED_DELAY_MS}ms, force=${FORCE}, skipped=${skipped})`,
);

async function worker() {
  while (!stop) {
    const r = queue.shift();
    if (!r) return;
    const text = [r.zh || r.en, r.genres, r.plot || r.plot_en].filter(Boolean).join("\n");
    try {
      const vec = await embedText(text.slice(0, 2000));
      upsert.run(r.id, MODEL, vec.length, JSON.stringify(vec), new Date().toISOString());
      done += 1;
      if (done % 50 === 0) {
        const elapsed = (Date.now() - started) / 1000;
        const rate = done / Math.max(elapsed, 1);
        console.log(
          `  … ${done} embedded (${queue.length} left, ~${rate.toFixed(2)}/s, ETA ~${(queue.length / Math.max(rate, 0.01) / 60).toFixed(1)}m)`,
        );
      }
    } catch (e) {
      failed += 1;
      console.warn(`  fail ${r.id}: ${e.message ?? e}`);
      if (failed > 40) {
        console.error("too many failures — stopping");
        stop = true;
        return;
      }
    }
    if (EMBED_DELAY_MS > 0) await sleep(EMBED_DELAY_MS);
  }
}

await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()));

console.log(`done=${done} skipped=${skipped} failed=${failed}`);
process.exit(failed && !done ? 1 : 0);
