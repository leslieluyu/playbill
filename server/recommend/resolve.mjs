/**
 * Stage 2: Bind QuerySpec focus names → catalog person/work ids → base set.
 *
 * Hard entity locks only after a successful bind. Unresolved people/works/similar
 * claims are demoted into themes + semanticQuery and searched as catalog — never
 * a hard-empty from a false-positive name parse.
 */
import { searchCatalog } from "../search.mjs";

function workIdFromHref(href) {
  const m = String(href ?? "").match(/\/(?:movies|tvs|tv)\/([^/]+)/);
  return m?.[1] ?? null;
}

function resolvePersonIdFromHit(db, hit) {
  if (hit.type !== "director" && hit.type !== "person") return null;
  const peopleHref = String(hit.href ?? "").match(/\/people\/(\d+)\//);
  if (peopleHref) return Number(peopleHref[1]);
  const zh = String(hit.titleZh ?? "").trim();
  const en = String(hit.titleEn ?? "").trim();
  if (!zh && !en) return null;
  const row = db
    .prepare(
      `SELECT id FROM people
       WHERE (? != '' AND (zh = ? OR zh LIKE ?))
          OR (? != '' AND (en = ? OR en LIKE ?))
       ORDER BY (zh = ?) DESC, (en = ?) DESC
       LIMIT 1`,
    )
    .get(zh, zh, zh ? `%${zh}%` : "", en, en, en ? `%${en}%` : "", zh, en);
  return row?.id ?? null;
}

function lookupPersonByName(db, name) {
  const n = String(name ?? "").trim();
  if (!n) return null;
  return (
    db
      .prepare(
        `SELECT id, zh, en FROM people
         WHERE zh = ? OR en = ? OR zh LIKE ? OR en LIKE ?
         ORDER BY (zh = ?) DESC, (en = ?) DESC
         LIMIT 1`,
      )
      .get(n, n, `%${n}%`, `%${n}%`, n, n) ?? null
  );
}

function workIdsForPerson(db, personId, role) {
  const roles =
    role === "cast"
      ? ["cast"]
      : role === "creator"
        ? ["creator"]
        : role === "any"
          ? ["director", "creator", "cast", "writer"]
          : ["director", "creator"];
  const ph = roles.map(() => "?").join(",");
  return db
    .prepare(
      `SELECT DISTINCT work_id FROM credits
       WHERE person_id = ? AND role IN (${ph})
       ORDER BY work_id`,
    )
    .all(personId, ...roles)
    .map((r) => r.work_id);
}

function genresForWork(db, workId) {
  return db
    .prepare(`SELECT name_zh FROM work_genres WHERE work_id = ?`)
    .all(workId)
    .map((r) => r.name_zh)
    .filter(Boolean);
}

function resolveWorkIdsByTitle(db, title) {
  /** @type {string[]} */
  const ids = [];
  for (const h of searchCatalog(db, title, 15)) {
    const id = workIdFromHref(h.href);
    if (!id || ids.includes(id)) continue;
    const zh = h.titleZh || "";
    const en = h.titleEn || "";
    if (zh === title || en === title || zh.includes(title) || en.includes(title)) {
      ids.unshift(id);
    } else {
      ids.push(id);
    }
  }
  const rows = db
    .prepare(`SELECT id FROM works WHERE zh = ? OR en = ? OR zh LIKE ? OR en LIKE ? LIMIT 5`)
    .all(title, title, `%${title}%`, `%${title}%`);
  for (const r of rows) {
    if (!ids.includes(r.id)) ids.push(r.id);
  }
  return ids;
}

function pushTheme(themes, label) {
  const t = String(label ?? "").trim();
  if (t.length < 2 || t.length > 24) return;
  if (!themes.includes(t)) themes.push(t);
}

/**
 * @param {import("node:sqlite").DatabaseSync} db
 * @param {import("./parse-intent.mjs").QuerySpec} spec
 */
export function resolveQuery(db, spec) {
  /** @type {string[]} */
  const unresolvedPeople = [];
  /** @type {string[]} */
  const unresolvedWorks = [];
  /** @type {string[]} */
  const unresolvedSimilar = [];
  /** @type {number[]} */
  const personIds = [];
  /** @type {string[]} */
  const focusedWorkIds = [];
  /** @type {string[]} */
  const similarWorkIds = [];
  /** @type {string[]} */
  const seededGenres = [];

  for (const person of spec.focus.people ?? []) {
    let pid = null;
    const row = lookupPersonByName(db, person.name);
    if (row) pid = row.id;
    if (pid == null) {
      for (const h of searchCatalog(db, person.name, 20)) {
        pid = resolvePersonIdFromHit(db, h);
        if (pid != null) break;
      }
    }
    if (pid == null) {
      unresolvedPeople.push(person.name);
      continue;
    }
    personIds.push(pid);
    for (const id of workIdsForPerson(db, pid, person.role)) {
      if (!focusedWorkIds.includes(id)) focusedWorkIds.push(id);
    }
  }

  for (const title of spec.focus.works ?? []) {
    const ids = resolveWorkIdsByTitle(db, title);
    if (!ids.length) {
      unresolvedWorks.push(title);
      continue;
    }
    for (const id of ids) {
      if (!focusedWorkIds.includes(id)) focusedWorkIds.push(id);
    }
  }

  for (const title of spec.focus.similarTo ?? []) {
    const ids = resolveWorkIdsByTitle(db, title);
    if (!ids.length) {
      unresolvedSimilar.push(title);
      continue;
    }
    const primary = ids[0];
    if (!similarWorkIds.includes(primary)) similarWorkIds.push(primary);
    for (const g of genresForWork(db, primary)) {
      if (!seededGenres.includes(g)) seededGenres.push(g);
    }
  }

  const filters = {
    ...spec.filters,
    places: { ...spec.filters.places, values: [...spec.filters.places.values] },
    genres: { ...spec.filters.genres, values: [...spec.filters.genres.values] },
    genresExclude: [...spec.filters.genresExclude],
  };

  if (similarWorkIds.length && !filters.genres.values.length && seededGenres.length) {
    let seed = [...seededGenres];
    const lighter = (spec.focus.themes ?? []).some((t) => /轻|松|愈|温/.test(t));
    if (lighter) {
      const soft = seed.filter((g) => !["犯罪", "恐怖", "战争"].includes(g));
      if (soft.length) seed = soft;
      if (!seed.includes("喜剧")) seed = [...seed, "喜剧"];
      filters.genres.op = "any";
    } else {
      filters.genres.op = "any";
    }
    filters.genres.values = seed.slice(0, 4);
  }

  const askedPeople = (spec.focus.people ?? []).length > 0;
  const askedWorks = (spec.focus.works ?? []).length > 0;
  const askedSimilar = (spec.focus.similarTo ?? []).length > 0;

  /** @type {string[]} */
  const demoted = [];
  let focusPeople = [...(spec.focus.people ?? [])];
  let focusWorks = [...(spec.focus.works ?? [])];
  let focusSimilar = [...(spec.focus.similarTo ?? [])];
  let themes = [...(spec.focus.themes ?? [])];
  let semanticQuery = String(spec.semanticQuery ?? "");

  // Bind-or-demote: zero successful binds → soft mood/semantic, not hard empty.
  if (askedPeople && !personIds.length) {
    for (const name of unresolvedPeople) {
      demoted.push(name);
      pushTheme(themes, name);
    }
    focusPeople = [];
    unresolvedPeople.length = 0;
  }
  if (askedWorks && !focusedWorkIds.length) {
    for (const title of unresolvedWorks) {
      demoted.push(title);
      pushTheme(themes, title);
    }
    focusWorks = [];
    unresolvedWorks.length = 0;
  }
  if (askedSimilar && !similarWorkIds.length) {
    for (const title of unresolvedSimilar) {
      demoted.push(title);
      pushTheme(themes, `像${title}`);
    }
    focusSimilar = [];
    unresolvedSimilar.length = 0;
  }

  if (demoted.length) {
    const extra = demoted.join(" ");
    if (extra && !semanticQuery.includes(extra)) {
      semanticQuery = `${semanticQuery} ${extra}`.trim();
    }
  }

  const nextSpec = {
    ...spec,
    filters,
    focus: {
      ...spec.focus,
      people: focusPeople,
      works: focusWorks,
      similarTo: focusSimilar,
      themes,
    },
    semanticQuery,
  };
  // Do NOT rebuild ConstraintPlan here with semanticQuery/notes — those LLM
  // strings often contain genre words (e.g. 「家庭剧」) and would falsely
  // hard-lock genres. index.mjs rebuilds the plan with the real user query.

  /** @type {'person'|'work'|'similar'|'catalog'} */
  let base = "catalog";
  if (personIds.length) base = "person";
  else if (focusedWorkIds.length) base = "work";
  else if (similarWorkIds.length) base = "similar";

  return {
    spec: nextSpec,
    base,
    personIds,
    workIds: focusedWorkIds,
    similarWorkIds,
    unresolved: [...unresolvedPeople, ...unresolvedWorks, ...unresolvedSimilar],
    seededGenres,
    demoted,
  };
}
