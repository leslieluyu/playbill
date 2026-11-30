/**
 * Hard/soft ConstraintPlan — empty results beat violating hard constraints.
 */
import { detectGenresFromQuery, KID_EXCLUDE_GENRES } from "./vocab.mjs";

/**
 * @typedef {{
 *   hard: {
 *     kind: 'movie'|'tv'|'any',
 *     yearMin: number|null,
 *     yearMax: number|null,
 *     places: { op: 'all'|'any', values: string[] },
 *     genres: { op: 'all'|'any', values: string[] },
 *     genresExclude: string[],
 *     formsInclude: string[],
 *   },
 *   soft: {
 *     familyFriendly: boolean,
 *     ageMax: number|null,
 *     ageMin: number|null,
 *     quality: 'high'|'any',
 *     themes: string[],
 *     genresExcludeSoft: string[],
 *   },
 *   locks: {
 *     year: boolean,
 *     places: boolean,
 *     genres: boolean,
 *     crime: boolean,
 *     entity: boolean,
 *   },
 *   rulings: string[],
 * }} ConstraintPlan
 */

function userExplicitAnimExclude(query) {
  return /不要动画|别(?:要)?动画|非动画|不要卡通|no\s*animation|live[\s-]?action/i.test(
    String(query ?? ""),
  );
}

function userAskedCrime(query, genreValues) {
  const q = String(query ?? "");
  return (
    /警匪|刑侦|罪案|犯罪|黑帮|黑道/.test(q) || (genreValues ?? []).includes("犯罪")
  );
}

/**
 * Finalize QuerySpec into a ConstraintPlan and rewrite filters so execute
 * only hard-filters hard constraints. Soft kid excludes stay on the plan.
 *
 * @param {string} query
 * @param {import("./parse-intent.mjs").QuerySpec} spec
 * @returns {ConstraintPlan}
 */
export function buildConstraintPlan(query, spec) {
  const mentionedGenres = detectGenresFromQuery(query);
  const crime = userAskedCrime(query, [
    ...spec.filters.genres.values,
    ...mentionedGenres,
  ]);
  const entity =
    (spec.focus.people?.length ?? 0) > 0 ||
    (spec.focus.works?.length ?? 0) > 0 ||
    (spec.focus.similarTo?.length ?? 0) > 0;

  /** @type {string[]} */
  const rulings = [];

  if (mentionedGenres.length) {
    const same =
      mentionedGenres.length === spec.filters.genres.values.length &&
      mentionedGenres.every((g) => spec.filters.genres.values.includes(g));
    if (!same) {
      spec.filters.genres.values = mentionedGenres;
      rulings.push("hard genres ← 用户点名类型");
    }
  }

  /** @type {string[]} */
  const hardExclude = [];
  if (userExplicitAnimExclude(query) || spec.kind === "tv") {
    hardExclude.push("动画");
  }
  for (const g of spec.filters.genresExclude) {
    if (g === "动画") continue;
    if (new RegExp(`不要${g}|别(?:要)?${g}|非${g}`).test(query)) {
      if (!hardExclude.includes(g)) hardExclude.push(g);
    }
  }

  /** @type {string[]} */
  let softExclude = [];
  if (spec.filters.familyFriendly) {
    softExclude = KID_EXCLUDE_GENRES.filter(
      (g) => !spec.filters.genres.values.includes(g),
    );
    if (crime) {
      softExclude = softExclude.filter((g) => g !== "犯罪");
      rulings.push("冲突裁决：显式警匪/犯罪 → 不得 hard-exclude 犯罪");
    }
  }

  // Living filters carry HARD excludes only.
  spec.filters.genresExclude = [...hardExclude];
  if (crime) {
    spec.filters.genresExclude = spec.filters.genresExclude.filter((g) => g !== "犯罪");
  }

  /** @type {ConstraintPlan} */
  const plan = {
    hard: {
      kind: spec.kind,
      yearMin: spec.filters.yearMin,
      yearMax: spec.filters.yearMax,
      places: {
        op: spec.filters.places.op,
        values: [...spec.filters.places.values],
      },
      genres: {
        op: spec.filters.genres.op,
        values: [...spec.filters.genres.values],
      },
      genresExclude: [...spec.filters.genresExclude],
      formsInclude: [...spec.filters.formsInclude],
    },
    soft: {
      familyFriendly: spec.filters.familyFriendly,
      ageMax: spec.filters.ageMax,
      ageMin: spec.filters.ageMin,
      quality: spec.filters.quality,
      themes: [...(spec.focus.themes ?? [])],
      genresExcludeSoft: softExclude,
    },
    locks: {
      year: spec.filters.yearMin != null || spec.filters.yearMax != null,
      places: spec.filters.places.values.length > 0,
      genres: spec.filters.genres.values.length > 0,
      crime,
      entity,
    },
    rulings,
  };

  spec.constraintPlan = plan;
  return plan;
}

export function describeHardLocks(plan) {
  if (!plan) return [];
  const bits = [];
  if (plan.locks.year) {
    bits.push(`年份${plan.hard.yearMin ?? "…"}–${plan.hard.yearMax ?? "…"}`);
  }
  if (plan.locks.places && plan.hard.places.values.length) {
    bits.push(`地区${plan.hard.places.values.join("/")}`);
  }
  if (plan.locks.genres && plan.hard.genres.values.length) {
    const join = plan.hard.genres.op === "any" ? "/" : "+";
    bits.push(`类型${plan.hard.genres.values.join(join)}`);
  }
  if (plan.locks.crime) bits.push("保留犯罪");
  if (plan.locks.entity) bits.push("实体锁定");
  return bits;
}

/** Only allowed widen: genres.op all → any, same hard genre set. */
export function canWidenGenresAllToAny(plan) {
  return Boolean(
    plan && plan.hard.genres.values.length > 1 && plan.hard.genres.op === "all",
  );
}
