/**
 * Stage 3: Hard filters only. Soft widen may flip genres.op all→any inside the
 * same hard genre set — never drop year / places / genres / crime / entity.
 */
import { PLACE_MATCHERS } from "./vocab.mjs";
import { softMinAge, sortCertsForDisplay } from "../../scripts/lib/parental.mjs";
import { semanticScoresForPlan } from "./semantic.mjs";
import { canWidenGenresAllToAny, describeHardLocks } from "./constraint-plan.mjs";

const WORK_SELECT = `
  SELECT w.id, w.kind, w.zh, w.en, w.year_start, w.form, w.poster, w.runtime, w.place,
         COALESCE(list_c.cnt, 0) AS list_count,
         (
           SELECT r.value FROM ratings r
           WHERE r.work_id = w.id AND r.source = 'douban'
           ORDER BY r.fetched_at DESC LIMIT 1
         ) AS douban,
         (
           SELECT r.value FROM ratings r
           WHERE r.work_id = w.id AND r.source = 'imdb'
           ORDER BY r.fetched_at DESC LIMIT 1
         ) AS imdb,
         (
           SELECT group_concat(g.name_zh, '·')
           FROM work_genres g WHERE g.work_id = w.id
         ) AS genres
  FROM works w
  LEFT JOIN (
    SELECT work_id, COUNT(DISTINCT list_id) AS cnt
    FROM list_entries GROUP BY work_id
  ) list_c ON list_c.work_id = w.id
`;

export function fetchWorkRowsByIds(db, ids) {
  if (!ids.length) return [];
  const placeholders = ids.map(() => "?").join(",");
  const rows = db.prepare(`${WORK_SELECT} WHERE w.id IN (${placeholders})`).all(...ids);
  const byId = new Map(rows.map((r) => [r.id, r]));
  return ids.map((id) => byId.get(id)).filter(Boolean);
}

const PLACE_SQL = {
  中国大陆: ["%中国大陆%", "%Mainland%"],
  中国香港: ["%中国香港%", "%Hong Kong%"],
  中国台湾: ["%中国台湾%", "%Taiwan%"],
  华语: ["%中国大陆%", "%中国香港%", "%中国台湾%", "%China%", "%Taiwan%", "%Hong Kong%"],
  韩国: ["%韩国%", "%Korea%"],
  日本: ["%日本%", "%Japan%"],
  美国: ["%美国%", "%USA%", "%United States%", "%U.S.%"],
  英国: ["%英国%", "%UK%", "%United Kingdom%", "%Britain%"],
};

function loadCatalogSlice(db, filters, kind, limit = 200, preferIds = null) {
  const where = [];
  const params = [];

  if (kind === "movie" || kind === "tv") {
    where.push("w.kind = ?");
    params.push(kind);
  }

  if (preferIds?.length) {
    const ph = preferIds.map(() => "?").join(",");
    where.push(`w.id IN (${ph})`);
    params.push(...preferIds);
  }

  const genres = filters.genres.values;
  if (genres.length) {
    if (filters.genres.op === "any") {
      const parts = genres.map(
        () => `EXISTS (SELECT 1 FROM work_genres g WHERE g.work_id = w.id AND g.name_zh = ?)`,
      );
      where.push(`(${parts.join(" OR ")})`);
      params.push(...genres);
    } else {
      for (const g of genres) {
        where.push(
          `EXISTS (SELECT 1 FROM work_genres g WHERE g.work_id = w.id AND g.name_zh = ?)`,
        );
        params.push(g);
      }
    }
  }

  if (filters.places.values.length) {
    const placeClauses = [];
    for (const p of filters.places.values) {
      const likes = PLACE_SQL[p];
      if (!likes?.length) continue;
      placeClauses.push(`(${likes.map(() => "w.place LIKE ?").join(" OR ")})`);
      params.push(...likes);
    }
    if (placeClauses.length) {
      where.push(
        filters.places.op === "any" ? `(${placeClauses.join(" OR ")})` : `(${placeClauses.join(" AND ")})`,
      );
    }
  }

  for (const g of filters.genresExclude) {
    if (g === "动画") {
      where.push(`(w.form IS NULL OR w.form != '动画')`);
      where.push(`NOT EXISTS (SELECT 1 FROM work_genres g WHERE g.work_id = w.id AND g.name_zh = '动画')`);
    }
  }

  if (filters.yearMin != null && Number.isFinite(filters.yearMin)) {
    where.push("w.year_start IS NOT NULL AND w.year_start >= ?");
    params.push(filters.yearMin);
  }
  if (filters.yearMax != null && Number.isFinite(filters.yearMax)) {
    where.push("w.year_start IS NOT NULL AND w.year_start <= ?");
    params.push(filters.yearMax);
  }

  return db
    .prepare(
      `${WORK_SELECT}
       ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
       ORDER BY list_count DESC, (douban IS NULL), douban DESC
       LIMIT ?`,
    )
    .all(...params, limit);
}

function loadCertifications(db, workIds) {
  const map = new Map();
  if (!workIds.length) return map;
  try {
    const ph = workIds.map(() => "?").join(",");
    const rows = db
      .prepare(
        `SELECT work_id, country, certification, meaning_zh, meaning_en, age_approx, descriptors, note
         FROM work_certifications WHERE work_id IN (${ph}) AND source = 'tmdb'`,
      )
      .all(...workIds);
    for (const r of rows) {
      const list = map.get(r.work_id) ?? [];
      list.push(r);
      map.set(r.work_id, list);
    }
    for (const [id, list] of map) map.set(id, sortCertsForDisplay(list));
  } catch {
    /* optional table */
  }
  return map;
}

function genreHitCount(row, need) {
  const gs = new Set(String(row.genres ?? "").split("·").filter(Boolean));
  return need.reduce((n, g) => n + (gs.has(g) ? 1 : 0), 0);
}

function applyInMemoryFilters(rows, filters, { skipGenre = false, skipPlace = false } = {}) {
  let out = rows;
  let emptyReason = null;

  if (!skipPlace && filters.places.values.length) {
    const matchers = filters.places.values
      .map((p) => ({ p, re: PLACE_MATCHERS[p] }))
      .filter((x) => x.re);
    if (matchers.length) {
      out = out.filter((r) => {
        const place = String(r.place ?? "");
        const hits = matchers.filter(({ re }) => re.test(place)).length;
        return filters.places.op === "any" ? hits >= 1 : hits === matchers.length;
      });
      if (!out.length) emptyReason = "该地区在片库中暂无匹配作品";
    }
  }

  if (!emptyReason && !skipGenre && filters.genres.values.length) {
    const need = filters.genres.values;
    const matchAll = filters.genres.op !== "any";
    const minHits = matchAll ? need.length : 1;
    const filtered = out.filter((r) => genreHitCount(r, need) >= minHits);
    if (filtered.length) out = filtered;
    else {
      const joiner = matchAll ? "+" : "/";
      const genreLabel = need.slice(0, 4).join(joiner);
      const placeLabel = filters.places.values.slice(0, 3).join("/");
      emptyReason = placeLabel
        ? `没有同时满足「${placeLabel}」与类型「${genreLabel}」的作品`
        : matchAll
          ? `没有同时满足类型「${genreLabel}」的作品`
          : `没有类型含「${genreLabel}」的作品`;
      out = [];
    }
  }

  if (!emptyReason && filters.genresExclude.length) {
    const bad = new Set(filters.genresExclude);
    out = out.filter((r) => {
      const gs = String(r.genres ?? "").split("·").filter(Boolean);
      if (bad.has("动画") && (r.form === "动画" || gs.includes("动画"))) return false;
      return !gs.some((g) => bad.has(g) && g !== "动画");
    });
  }

  if (!emptyReason && (filters.yearMin != null || filters.yearMax != null)) {
    const ymin = filters.yearMin;
    const ymax = filters.yearMax;
    const filtered = out.filter((r) => {
      const y = r.year_start;
      if (y == null) return false;
      if (ymin != null && y < ymin) return false;
      if (ymax != null && y > ymax) return false;
      return true;
    });
    if (filtered.length) out = filtered;
    else {
      const label =
        ymin != null && ymax != null
          ? `${ymin}–${ymax}`
          : ymin != null
            ? `≥${ymin}`
            : `≤${ymax}`;
      emptyReason = `没有符合年份「${label}」与其它条件的作品`;
      out = [];
    }
  }

  return { rows: out, emptyReason };
}

/**
 * @param {import("node:sqlite").DatabaseSync} db
 * @param {ReturnType<import("./resolve.mjs").resolveQuery>} bound
 * @param {{ candidateLimit?: number }} [opts]
 */
export function executeQuery(db, bound, opts = {}) {
  const spec = bound.spec;
  const filters = structuredClone(spec.filters);
  const candidateLimit = opts.candidateLimit ?? 80;
  /** @type {string[]} */
  const widenSteps = [];
  let regionLocked = false;
  /** @type {string|null} */
  let emptyReason = null;

  const excludeIds = new Set(bound.similarWorkIds ?? []);

  // --- Entity-locked bases: no soft widen into unrelated catalog ---
  if (bound.base === "person" || bound.base === "work") {
    if (!bound.workIds.length) {
      const who = bound.unresolved[0] || spec.focus.people[0]?.name || "该人物/作品";
      return {
        rows: [],
        emptyReason: `未在片库找到「${who}」的匹配作品`,
        regionLocked: false,
        base: bound.base,
        unresolved: bound.unresolved,
        certByWork: new Map(),
        semanticScores: new Map(),
        widenSteps: [],
      };
    }
    let rows = fetchWorkRowsByIds(db, bound.workIds);
    if (spec.kind === "movie" || spec.kind === "tv") {
      const pref = rows.filter((r) => r.kind === spec.kind);
      if (pref.length) rows = pref;
    }
    const mem = applyInMemoryFilters(rows, filters);
    const certByWork = loadCertifications(
      db,
      mem.rows.map((r) => r.id),
    );
    return {
      rows: mem.rows,
      emptyReason: mem.emptyReason,
      regionLocked: filters.places.values.length > 0,
      base: bound.base,
      unresolved: bound.unresolved,
      certByWork,
      semanticScores: new Map(),
      widenSteps: [],
    };
  }

  if (bound.base === "similar" && !(bound.similarWorkIds ?? []).length && bound.unresolved.length) {
    return {
      rows: [],
      emptyReason: `未在片库找到参照作品「${bound.unresolved[0]}」`,
      regionLocked: false,
      base: bound.base,
      unresolved: bound.unresolved,
      certByWork: new Map(),
      semanticScores: new Map(),
      widenSteps: [],
    };
  }

  // Semantic pool (may enlarge candidate ids before SQL)
  const semanticScores = semanticScoresForPlan(db, {
    semanticQuery: spec.semanticQuery,
    similarWorkIds: bound.similarWorkIds,
  });
  const semanticIds = [...semanticScores.keys()].slice(0, 160);

  function runSlice(f, { useSemanticPool = false } = {}) {
    const prefer =
      useSemanticPool && semanticIds.length ? semanticIds : null;
    let rows = loadCatalogSlice(
      db,
      f,
      spec.kind === "movie" || spec.kind === "tv" ? spec.kind : "any",
      Math.max(candidateLimit * 4, 160),
      prefer,
    );
    // If semantic pool too narrow after filters, also load unscoped catalog slice and merge.
    if (prefer && rows.length < 8) {
      const more = loadCatalogSlice(
        db,
        f,
        spec.kind === "movie" || spec.kind === "tv" ? spec.kind : "any",
        Math.max(candidateLimit * 3, 120),
        null,
      );
      const seen = new Set(rows.map((r) => r.id));
      for (const r of more) {
        if (seen.has(r.id)) continue;
        seen.add(r.id);
        rows.push(r);
      }
    }
    if (excludeIds.size) rows = rows.filter((r) => !excludeIds.has(r.id));
    return applyInMemoryFilters(rows, f);
  }

  // Kid anim pool
  const excludeAnim = filters.genresExclude.includes("动画");
  const preferAnimPool =
    filters.familyFriendly &&
    spec.kind !== "tv" &&
    bound.base === "catalog" &&
    !excludeAnim &&
    (filters.formsInclude.includes("动画") ||
      filters.genres.values.includes("动画") ||
      !filters.genres.values.length);

  let result = runSlice(filters, {
    useSemanticPool: bound.base === "similar" || Boolean(spec.semanticQuery),
  });

  if (preferAnimPool && result.rows.length < 5) {
    const kidRows = db
      .prepare(
        `${WORK_SELECT}
         WHERE w.kind = 'movie'
           AND (
             w.form = '动画'
             OR EXISTS (
               SELECT 1 FROM work_genres g
               WHERE g.work_id = w.id AND g.name_zh IN ('动画','家庭','儿童')
             )
           )
         ORDER BY list_count DESC, (douban IS NULL), douban DESC
         LIMIT 200`,
      )
      .all();
    if (kidRows.length >= 5) {
      result = applyInMemoryFilters(kidRows, filters);
    }
  }

  const plan = spec.constraintPlan ?? null;

  // Sole allowed widen: hard genres op all → any (same genre set). Keep year/places/crime.
  if (!result.rows.length && canWidenGenresAllToAny(plan)) {
    const f2 = structuredClone(filters);
    f2.genres.op = "any";
    const widened = runSlice(f2, { useSemanticPool: true });
    if (widened.rows.length) {
      const kept = describeHardLocks(plan).join("、") || "硬约束";
      widenSteps.push(`类型 ${filters.genres.values.join("+")} → 含其一（仍保留：${kept}）`);
      result = widened;
      filters.genres.op = "any";
      if (plan) plan.hard.genres.op = "any";
    }
  }

  // Age is SOFT: prefer age-fitting rows, never empty the hard-filtered set.
  let rows = result.rows;
  emptyReason = result.emptyReason;
  if (filters.places.values.length) regionLocked = true;

  const certByWork = loadCertifications(
    db,
    rows.map((r) => r.id),
  );

  if (!emptyReason && filters.familyFriendly && filters.ageMax != null && rows.length) {
    const capped = rows.filter((r) => {
      const age = softMinAge(certByWork.get(r.id) ?? []);
      if (age == null) return true;
      return age <= filters.ageMax + 2;
    });
    if (capped.length) rows = capped;
    // else keep all hard survivors — age soft-rank handles the rest in rank.mjs
  }

  if (rows.length > candidateLimit * 3) {
    rows = [...rows]
      .sort(
        (a, b) =>
          (semanticScores.get(b.id) ?? 0) - (semanticScores.get(a.id) ?? 0) ||
          (b.list_count ?? 0) - (a.list_count ?? 0) ||
          (b.douban ?? 0) - (a.douban ?? 0),
      )
      .slice(0, candidateLimit * 3);
  }

  // Reflect widen onto bound.spec for public intent
  bound.spec.filters.genres = filters.genres;

  return {
    rows,
    emptyReason,
    regionLocked,
    base: bound.base,
    unresolved: bound.unresolved,
    certByWork,
    semanticScores,
    widenSteps,
  };
}
