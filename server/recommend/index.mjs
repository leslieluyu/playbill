/**
 * Recommend orchestration: parse → resolve → execute → rank → present.
 */
import { OLLAMA_MODEL } from "./ollama.mjs";
import {
  parseQuerySpec,
  specToPublicIntent,
  summarizeIntent,
} from "./parse-intent.mjs";
import { buildConstraintPlan, describeHardLocks } from "./constraint-plan.mjs";
import { resolveQuery } from "./resolve.mjs";
import { executeQuery } from "./execute.mjs";
import { heuristicPick, rankRows } from "./rank.mjs";
import { attachListLabels, ollamaPick, parentalMeta, present } from "./present.mjs";

const SPEC_CACHE_TTL_MS = 15 * 60 * 1000;
/** @type {Map<string, { at: number, spec: Awaited<ReturnType<typeof parseQuerySpec>> }>} */
const specCache = new Map();

async function specForQuery(query) {
  const hit = specCache.get(query);
  if (hit && Date.now() - hit.at < SPEC_CACHE_TTL_MS) return { spec: hit.spec, cached: true };
  const spec = await parseQuerySpec(query);
  // Cache a deep-ish clone so resolve mutations don't poison the cache.
  const frozen = structuredClone(spec);
  specCache.set(query, { at: Date.now(), spec: frozen });
  if (specCache.size > 200) {
    const oldest = [...specCache.entries()].sort((a, b) => a[1].at - b[1].at)[0];
    if (oldest) specCache.delete(oldest[0]);
  }
  return { spec: structuredClone(frozen), cached: false };
}

/**
 * @param {import("node:sqlite").DatabaseSync} db
 * @param {string} query
 * @param {{
 *   limit?: number,
 *   rerank?: boolean,
 *   offset?: number,
 *   excludeIds?: string[],
 *   onStage?: (stage: string, payload?: object) => void,
 * }} [opts]
 */
export async function recommendCatalog(db, query, opts = {}) {
  const limit = Math.min(Math.max(Number(opts.limit) || 8, 1), 20);
  const rerank = opts.rerank === true;
  const excludeIds = new Set((opts.excludeIds ?? []).filter(Boolean));
  let offset = Math.max(0, Number(opts.offset) || 0);
  const onStage = typeof opts.onStage === "function" ? opts.onStage : null;
  const started = Date.now();
  const requestedOffset = offset;
  const refreshing = offset > 0 || excludeIds.size > 0;
  let wrapped = false;

  onStage?.("start", { message: refreshing ? "换一批…" : "收到描述…" });

  const { spec, cached } = await specForQuery(query);
  let intentOut = specToPublicIntent(spec);
  onStage?.("intent", {
    message: cached
      ? `沿用理解：${summarizeIntent(intentOut)}`
      : `理解为：${summarizeIntent(intentOut)}`,
    intent: intentOut,
    cached,
  });

  onStage?.("resolve", { message: "校验硬约束并解析人物/作品…" });
  const bound = resolveQuery(db, spec);
  // Rebuild with the *user* query (not semanticQuery) so LLM phrasing cannot
  // invent hard genres. Also refreshes entity lock after bind-or-demote.
  buildConstraintPlan(query, bound.spec);
  if (bound.demoted?.length) {
    bound.spec.constraintPlan.rulings = [
      ...(bound.spec.constraintPlan.rulings ?? []),
      `实体未绑定→降级氛围: ${bound.demoted.slice(0, 3).join("、")}`,
    ];
  }
  intentOut = specToPublicIntent(bound.spec);
  const hardBits = describeHardLocks(bound.spec.constraintPlan);
  if (hardBits.length) {
    onStage?.("resolve", {
      message: `硬约束：${hardBits.join(" · ")}`,
      constraintPlan: bound.spec.constraintPlan,
    });
  }

  onStage?.("candidates", { message: "在硬约束内检索（结构过滤 + 情节相近）…" });
  const executed = executeQuery(db, bound, { candidateLimit: 80 });
  intentOut = specToPublicIntent(bound.spec);

  let candidates = rankRows(executed.rows, bound.spec, {
    certByWork: executed.certByWork,
    focusWorkIds: new Set(bound.workIds),
    similarWorkIds: new Set(bound.similarWorkIds ?? []),
    semanticScores: executed.semanticScores ?? new Map(),
    limit: 80,
  });
  const emptyReason = executed.emptyReason;
  const widenSteps = executed.widenSteps ?? [];

  if (excludeIds.size) {
    candidates = candidates.filter((c) => !excludeIds.has(c.id));
  }
  const rankedTotal = candidates.length;

  if (offset >= rankedTotal && rankedTotal > 0) {
    offset = 0;
    wrapped = true;
  }
  const window = candidates.slice(offset);

  let candMsg = emptyReason
    ? emptyReason
    : refreshing
      ? `候选 ${rankedTotal} 部 · 从第 ${offset + 1} 部起`
      : `从片库筛出 ${rankedTotal} 部候选`;
  if (widenSteps.length && !emptyReason) {
    candMsg += `（已放宽：${widenSteps.join("；")}）`;
  }
  onStage?.("candidates", {
    message: candMsg,
    count: rankedTotal,
    offset,
    emptyReason,
    base: executed.base,
    unresolved: executed.unresolved,
    widenSteps,
  });

  let picked;
  let modelPickCount = 0;
  let paddedCount = 0;

  if (rerank) {
    onStage?.("rerank", { message: "本地模型精排中…" });
    picked = await ollamaPick(query, intentOut, window, limit);
    modelPickCount = picked.length;
    const chosen = new Set(picked.map((p) => p.id));
    const merged = [...picked];
    for (const c of window) {
      if (merged.length >= limit) break;
      if (chosen.has(c.id)) continue;
      chosen.add(c.id);
      merged.push({
        ...c,
        reason: modelPickCount > 0 ? "片单启发式补齐" : heuristicPick(intentOut, [c], 1)[0].reason,
      });
    }
    paddedCount = Math.max(0, merged.length - modelPickCount);
    picked = merged;
  } else {
    onStage?.("rerank", { message: "按类型命中、情节相近与质量排序…" });
    picked = heuristicPick(intentOut, window, limit);
    modelPickCount = picked.length;
  }

  attachListLabels(db, picked, 4);
  const items = picked.map(present);
  const consumed = offset + items.length;
  const hasMore = consumed < rankedTotal;
  const nextOffset = hasMore ? consumed : rankedTotal;

  const result = {
    query,
    intent: intentOut,
    parentalGuidance: parentalMeta(intentOut, items),
    items,
    emptyReason: items.length ? null : emptyReason,
    meta: {
      model: OLLAMA_MODEL,
      candidateCount: rankedTotal,
      elapsedMs: Date.now() - started,
      rerank,
      rankMode: rerank ? "llm" : "hybrid",
      modelPickCount,
      paddedCount,
      offset,
      requestedOffset,
      nextOffset,
      hasMore,
      wrapped,
      intentCached: cached,
      regionLocked: executed.regionLocked,
      entityLocked: executed.base === "person" || executed.base === "work",
      base: executed.base,
      unresolved: executed.unresolved,
      genresMatch: bound.spec.filters.genres.op,
      widenSteps,
      hardLocks: describeHardLocks(bound.spec.constraintPlan),
      constraintRulings: bound.spec.constraintPlan?.rulings ?? [],
      emptyReason: items.length ? null : emptyReason,
    },
  };

  let doneMsg = `选出 ${items.length} 部`;
  if (!items.length && emptyReason) {
    doneMsg = emptyReason;
  } else if (widenSteps.length) {
    doneMsg = `选出 ${items.length} 部（已放宽条件）`;
  } else if (rerank && paddedCount > 0 && modelPickCount > 0) {
    doneMsg = `选出 ${items.length} 部（模型精选 ${modelPickCount} · 补齐 ${paddedCount}）`;
  } else if (!rerank) {
    doneMsg = wrapped
      ? `选出 ${items.length} 部（已看完，从头再来）`
      : `选出 ${items.length} 部（混合排序${offset ? ` · 第 ${offset + 1}–${offset + items.length} 部` : ""}）`;
  }

  onStage?.("done", {
    message: doneMsg,
    count: items.length,
    modelPickCount,
    paddedCount,
    result,
  });

  return result;
}

export { parseQuerySpec, parseRecommendIntent, summarizeIntent, specToPublicIntent } from "./parse-intent.mjs";
export { buildConstraintPlan, describeHardLocks } from "./constraint-plan.mjs";
export { resolveQuery } from "./resolve.mjs";
export { executeQuery } from "./execute.mjs";
export { rankRows } from "./rank.mjs";
