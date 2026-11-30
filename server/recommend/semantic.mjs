/**
 * Semantic / hybrid retrieval helpers.
 * Prefer work_embeddings when present; fall back to FTS over plot-bearing body_tok.
 */
import { buildFtsMatch } from "../../scripts/lib/search-fts.mjs";

function workIdFromHref(href) {
  const m = String(href ?? "").match(/\/(?:movies|tvs|tv)\/([^/]+)/);
  return m?.[1] ?? null;
}

function parseVec(raw) {
  if (!raw) return null;
  if (Buffer.isBuffer(raw)) {
    try {
      return Float32Array.from(JSON.parse(raw.toString("utf8")));
    } catch {
      return null;
    }
  }
  if (typeof raw === "string") {
    try {
      return Float32Array.from(JSON.parse(raw));
    } catch {
      return null;
    }
  }
  return null;
}

function cosine(a, b) {
  if (!a?.length || !b?.length || a.length !== b.length) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  if (!na || !nb) return 0;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

export function embeddingsAvailable(db) {
  try {
    const row = db
      .prepare(`SELECT COUNT(*) AS c FROM sqlite_master WHERE type='table' AND name='work_embeddings'`)
      .get();
    if (!row?.c) return false;
    const n = db.prepare(`SELECT COUNT(*) AS c FROM work_embeddings`).get();
    return (n?.c ?? 0) > 0;
  } catch {
    return false;
  }
}

/** FTS semantic proxy: score works by BM25 over title/tags/body (includes plots). */
export function ftsSemanticScores(db, query, limit = 120) {
  /** @type {Map<string, number>} */
  const scores = new Map();
  const match = buildFtsMatch(query);
  if (!match) return scores;
  try {
    const rows = db
      .prepare(
        `SELECT href, bm25(search_fts, 10.0, 5.0, 1.0) AS rank
         FROM search_fts
         WHERE type IN ('movie', 'tv') AND search_fts MATCH ?
         ORDER BY rank
         LIMIT ?`,
      )
      .all(match, limit);
    // bm25 is lower-is-better; convert to positive similarity-ish score
    for (const r of rows) {
      const id = workIdFromHref(r.href);
      if (!id) continue;
      const s = 1 / (1 + Math.max(0, Number(r.rank) + 10));
      const prev = scores.get(id) ?? 0;
      if (s > prev) scores.set(id, s);
    }
  } catch {
    /* FTS missing or bad query */
  }
  return scores;
}

/**
 * Embedding nearest neighbors for a reference work (or query vector if provided).
 * @returns {Map<string, number>} cosine scores in [0,1]-ish
 */
export function embeddingNeighborScores(db, { workId = null, queryVec = null, limit = 120 } = {}) {
  /** @type {Map<string, number>} */
  const scores = new Map();
  if (!embeddingsAvailable(db)) return scores;

  let seed = queryVec;
  if (!seed && workId) {
    const row = db.prepare(`SELECT embedding FROM work_embeddings WHERE work_id = ?`).get(workId);
    seed = parseVec(row?.embedding);
  }
  if (!seed) return scores;

  const rows = db.prepare(`SELECT work_id, embedding FROM work_embeddings`).all();
  const scored = [];
  for (const r of rows) {
    if (workId && r.work_id === workId) continue;
    const v = parseVec(r.embedding);
    if (!v) continue;
    scored.push({ id: r.work_id, s: cosine(seed, v) });
  }
  scored.sort((a, b) => b.s - a.s);
  for (const x of scored.slice(0, limit)) scores.set(x.id, x.s);
  return scores;
}

/**
 * Build semantic score map for a recommend plan.
 * @param {import("node:sqlite").DatabaseSync} db
 * @param {{ semanticQuery?: string, similarWorkIds?: string[] }} opts
 */
export function semanticScoresForPlan(db, opts = {}) {
  /** @type {Map<string, number>} */
  const scores = new Map();
  const q = String(opts.semanticQuery ?? "").trim();
  const similarIds = opts.similarWorkIds ?? [];

  if (embeddingsAvailable(db) && similarIds.length) {
    const neigh = embeddingNeighborScores(db, { workId: similarIds[0], limit: 160 });
    for (const [id, s] of neigh) scores.set(id, Math.max(scores.get(id) ?? 0, s));
  }

  if (q) {
    const fts = ftsSemanticScores(db, q, 160);
    for (const [id, s] of fts) {
      // Blend: embeddings dominate when present; FTS always contributes a bit
      const prev = scores.get(id) ?? 0;
      scores.set(id, Math.max(prev, prev > 0 ? prev * 0.7 + s * 0.3 : s));
    }
  }

  return scores;
}
