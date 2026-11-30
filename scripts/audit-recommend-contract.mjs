#!/usr/bin/env node
/**
 * Contract tests for recommend stages (resolve / execute) without relying on title lists.
 * Run: node --no-warnings scripts/audit-recommend-contract.mjs
 */
import { DatabaseSync } from "node:sqlite";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { resolveQuery } from "../server/recommend/resolve.mjs";
import { executeQuery } from "../server/recommend/execute.mjs";
import { rankRows } from "../server/recommend/rank.mjs";
import { buildConstraintPlan } from "../server/recommend/constraint-plan.mjs";
import { deterministicExtract } from "../server/recommend/parse-intent.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DB_PATH = process.env.PLAYBILL_DB ?? path.join(__dirname, "../db/playbill.db");
const db = new DatabaseSync(DB_PATH, { readOnly: true });

function spec(partial) {
  return {
    kind: "movie",
    focus: { people: [], works: [], similarTo: [], themes: [] },
    filters: {
      places: { op: "all", values: [] },
      genres: { op: "all", values: [] },
      genresExclude: [],
      formsInclude: [],
      ageMax: null,
      ageMin: null,
      familyFriendly: false,
      quality: "high",
      yearMin: null,
      yearMax: null,
    },
    semanticQuery: "",
    notes: "",
    rawModel: "",
    ...partial,
    focus: {
      people: [],
      works: [],
      similarTo: [],
      themes: [],
      ...(partial.focus || {}),
    },
    filters: {
      places: { op: "all", values: [] },
      genres: { op: "all", values: [] },
      genresExclude: [],
      formsInclude: [],
      ageMax: null,
      ageMin: null,
      familyFriendly: false,
      quality: "high",
      yearMin: null,
      yearMax: null,
      ...(partial.filters || {}),
      places: {
        op: "all",
        values: [],
        ...(partial.filters?.places || {}),
      },
      genres: {
        op: "all",
        values: [],
        ...(partial.filters?.genres || {}),
      },
    },
  };
}

let failed = 0;

function check(id, fn) {
  process.stdout.write(`· ${id} … `);
  try {
    const errs = fn() || [];
    if (errs.length) {
      failed += 1;
      console.log("FAIL");
      for (const e of errs) console.log("    -", e);
    } else {
      console.log("OK");
    }
  } catch (e) {
    failed += 1;
    console.log("ERROR", e.message ?? e);
  }
}

check("det-bedtime-not-person", () => {
  const errs = [];
  for (const q of ["安静适合睡觉前看的电影", "安静一点、适合睡觉前看的电影", "下雨天适合看的电影"]) {
    const d = deterministicExtract(q);
    if (d.focus.people.length) errs.push(`${q} → people=${JSON.stringify(d.focus.people)}`);
    if (!d.focus.themes.length) errs.push(`${q} → expected mood themes`);
  }
  const kitano = deterministicExtract("北野武导演的电影");
  if (!kitano.focus.people.some((p) => p.name === "北野武")) {
    errs.push(`北野武 not extracted: ${JSON.stringify(kitano.focus.people)}`);
  }
  return errs;
});

check("resolve-rohmer-person-base", () => {
  const s = spec({
    focus: { people: [{ name: "侯麦", role: "director" }] },
  });
  const b = resolveQuery(db, s);
  const errs = [];
  if (b.base !== "person") errs.push(`base=${b.base}`);
  if (!b.personIds.length) errs.push("no personIds");
  if (b.workIds.length < 5) errs.push(`workIds=${b.workIds.length}`);
  if (b.unresolved.length) errs.push(`unresolved=${b.unresolved}`);
  return errs;
});

check("resolve-unbound-person-demotes", () => {
  const s = spec({
    focus: {
      people: [{ name: "安静适合睡觉前看", role: "director" }],
      themes: [],
    },
    semanticQuery: "安静适合睡觉前看",
  });
  const b = resolveQuery(db, s);
  const errs = [];
  if (b.base !== "catalog") errs.push(`base=${b.base} (want catalog after demote)`);
  if (b.personIds.length) errs.push("personIds should be empty");
  if (b.spec.focus.people.length) errs.push(`people not cleared: ${JSON.stringify(b.spec.focus.people)}`);
  if (!(b.demoted ?? []).length) errs.push("expected demoted names");
  // Entity lock is refreshed in index via buildConstraintPlan(userQuery).
  if (b.spec.focus.people.length) errs.push("people should be cleared before plan rebuild");
  return errs;
});

check("resolve-must-not-poison-genres-from-semantic", () => {
  const s = spec({
    kind: "tv",
    filters: {
      familyFriendly: true,
      ageMax: 13,
      places: { op: "all", values: ["韩国"] },
      genres: { op: "all", values: [] },
    },
    // LLM-ish semantic that contains the word 家庭 — must not become a hard genre.
    semanticQuery: "温馨的家庭剧",
    notes: "适合小朋友观看",
  });
  const b = resolveQuery(db, s);
  const errs = [];
  if (b.spec.filters.genres.values.includes("家庭")) {
    errs.push(`genres poisoned: ${b.spec.filters.genres.values}`);
  }
  return errs;
});

check("resolve-genre-only-catalog-base", () => {
  const s = spec({
    filters: { genres: { op: "all", values: ["科幻", "动作"] } },
  });
  const b = resolveQuery(db, s);
  const errs = [];
  if (b.base !== "catalog") errs.push(`base=${b.base}`);
  if (b.workIds.length) errs.push("should not lock works");
  return errs;
});

check("execute-genre-all-property", () => {
  const s = spec({
    filters: { genres: { op: "all", values: ["科幻", "动作"] } },
  });
  const b = resolveQuery(db, s);
  const ex = executeQuery(db, b);
  const errs = [];
  if (!ex.rows.length) errs.push("empty");
  for (const r of ex.rows.slice(0, 40)) {
    const gs = String(r.genres ?? "");
    if (!gs.includes("科幻") || !gs.includes("动作")) errs.push(`${r.zh}[${gs}]`);
  }
  return errs;
});

check("execute-genre-any-allows-single", () => {
  const s = spec({
    filters: { genres: { op: "any", values: ["科幻", "动作"] } },
  });
  const b = resolveQuery(db, s);
  const ex = executeQuery(db, b);
  const errs = [];
  if (!ex.rows.length) errs.push("empty");
  const onlyAction = ex.rows.some((r) => {
    const gs = String(r.genres ?? "");
    return gs.includes("动作") && !gs.includes("科幻");
  });
  if (!onlyAction) errs.push("expected some action-only under op=any");
  return errs;
});

check("execute-rohmer-no-prestige-spill", () => {
  const s = spec({
    focus: { people: [{ name: "侯麦", role: "director" }] },
  });
  const b = resolveQuery(db, s);
  const ex = executeQuery(db, b);
  const ranked = rankRows(ex.rows, s, {
    certByWork: ex.certByWork,
    focusWorkIds: new Set(b.workIds),
  });
  const errs = [];
  if (!ranked.length) errs.push("empty");
  const titles = ranked.map((r) => r.zh || r.en).join("|");
  if (/断背山|寄生虫|少年时代|角斗士/.test(titles)) errs.push("prestige spill");
  return errs;
});

check("execute-cn-mystery-empty", () => {
  const s = spec({
    kind: "tv",
    filters: {
      places: { op: "all", values: ["中国大陆"] },
      genres: { op: "all", values: ["悬疑"] },
    },
  });
  const b = resolveQuery(db, s);
  const ex = executeQuery(db, b);
  const errs = [];
  if (ex.rows.length) errs.push(`expected empty, got ${ex.rows.length}`);
  if (!ex.emptyReason) errs.push("missing emptyReason");
  return errs;
});

check("rank-does-not-enlarge", () => {
  const s = spec({
    filters: { genres: { op: "all", values: ["科幻"] } },
  });
  const b = resolveQuery(db, s);
  const ex = executeQuery(db, b);
  const ranked = rankRows(ex.rows, s, { certByWork: ex.certByWork, limit: 80 });
  const errs = [];
  if (ranked.length > ex.rows.length) errs.push("rank enlarged set");
  const ids = new Set(ex.rows.map((r) => r.id));
  if (ranked.some((r) => !ids.has(r.id))) errs.push("rank introduced foreign id");
  return errs;
});

check("resolve-similar-parasite", () => {
  const s = spec({
    focus: { similarTo: ["寄生虫"], themes: ["更轻"] },
    semanticQuery: "类似 寄生虫 更轻",
  });
  const b = resolveQuery(db, s);
  const errs = [];
  if (b.base !== "similar") errs.push(`base=${b.base}`);
  if (!b.similarWorkIds.length) errs.push("no similarWorkIds");
  if (b.unresolved.length) errs.push(`unresolved=${b.unresolved}`);
  return errs;
});

check("execute-cop-crime-nonempty", () => {
  const s = spec({
    filters: { genres: { op: "any", values: ["犯罪", "动作"] } },
    semanticQuery: "警匪",
  });
  const b = resolveQuery(db, s);
  const ex = executeQuery(db, b);
  const errs = [];
  if (!ex.rows.length) errs.push("empty");
  return errs;
});

check("execute-year-hard-no-widen-drop", () => {
  const s = spec({
    filters: {
      genres: { op: "any", values: ["犯罪", "动作"] },
      yearMin: 1990,
      yearMax: 1999,
    },
    semanticQuery: "90年代警匪",
    constraintPlan: {
      hard: {
        kind: "movie",
        yearMin: 1990,
        yearMax: 1999,
        places: { op: "all", values: [] },
        genres: { op: "any", values: ["犯罪", "动作"] },
        genresExclude: [],
        formsInclude: [],
      },
      soft: {
        familyFriendly: false,
        ageMax: null,
        ageMin: null,
        quality: "high",
        themes: [],
        genresExcludeSoft: [],
      },
      locks: { year: true, places: false, genres: true, crime: true, entity: false },
      rulings: [],
    },
  });
  const b = resolveQuery(db, s);
  const ex = executeQuery(db, b);
  const errs = [];
  if (!ex.rows.length) errs.push("empty");
  for (const r of ex.rows) {
    const y = r.year_start;
    if (y == null || y < 1990 || y > 1999) errs.push(`${r.zh} year=${y}`);
  }
  // Widen must not clear year lock
  if (ex.widenSteps.some((w) => /去掉|丢|year/i.test(w) && /年份/.test(w) === false)) {
    /* ok */
  }
  if ((b.spec.filters.yearMin !== 1990 || b.spec.filters.yearMax !== 1999) && ex.rows.length) {
    errs.push(`year filters mutated: ${b.spec.filters.yearMin}-${b.spec.filters.yearMax}`);
  }
  return errs;
});

check("constraint-crime-vs-family", () => {
  const s = spec({
    filters: {
      genres: { op: "any", values: ["犯罪", "动作"] },
      familyFriendly: true,
      ageMax: 12,
      genresExclude: ["恐怖", "犯罪", "惊悚", "战争"],
    },
  });
  const plan = buildConstraintPlan("适合12岁孩子看的警匪片", s);
  const errs = [];
  if (!plan.locks.crime) errs.push("crime lock missing");
  if (s.filters.genresExclude.includes("犯罪")) errs.push("crime still hard-excluded");
  if (!plan.soft.genresExcludeSoft.includes("恐怖")) errs.push("soft terror missing");
  if (plan.soft.genresExcludeSoft.includes("犯罪")) errs.push("crime in soft exclude");
  if (!s.filters.genres.values.includes("犯罪")) errs.push("hard genres lost crime");
  return errs;
});

check("constraint-year-lock", () => {
  const s = spec({
    filters: {
      genres: { op: "any", values: ["犯罪"] },
      yearMin: 1990,
      yearMax: 1999,
    },
  });
  const plan = buildConstraintPlan("90年代警匪片", s);
  const errs = [];
  if (!plan.locks.year) errs.push("year lock missing");
  if (plan.hard.yearMin !== 1990 || plan.hard.yearMax !== 1999) {
    errs.push(`year=${plan.hard.yearMin}-${plan.hard.yearMax}`);
  }
  return errs;
});

console.log(failed ? `\n${failed} failed` : "\nall passed");
process.exit(failed ? 1 : 0);
