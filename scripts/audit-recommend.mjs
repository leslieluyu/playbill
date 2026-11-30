#!/usr/bin/env node
/**
 * Systematic recommend invariant audit (no LLM rerank).
 * Run: OLLAMA_HOST=... node --no-warnings scripts/audit-recommend.mjs
 */
import { DatabaseSync } from "node:sqlite";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { recommendCatalog } from "../server/recommend.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DB_PATH = process.env.PLAYBILL_DB ?? path.join(__dirname, "../db/playbill.db");
const db = new DatabaseSync(DB_PATH, { readOnly: true });

const placeOf = db.prepare("SELECT place, kind, form FROM works WHERE id = ?");

/** @type {{ id: string, q: string, check: (r: any, rows: any[]) => string[] }} */
const CASES = [
  {
    id: "cn-mystery-tv",
    q: "国产悬疑剧",
    check: (r, rows) => {
      const fails = [];
      // LLM must emit AND constraints: tv ∩ 中国大陆 ∩ 悬疑 — then catalog may be empty.
      if (r.intent.kind !== "tv") fails.push(`kind=${r.intent.kind}`);
      if (!(r.intent.placesInclude || []).includes("中国大陆")) {
        fails.push(`placesInclude=${JSON.stringify(r.intent.placesInclude)}`);
      }
      if (!r.intent.genresInclude.includes("悬疑")) fails.push("missing 悬疑");
      if (rows.some((x) => /美国|英国|韩国|日本/.test(x.place || ""))) fails.push("foreign spill");
      if (rows.length) fails.push(`expected empty AND miss, got ${rows.length}`);
      if (!r.emptyReason && !r.meta?.emptyReason) fails.push("missing emptyReason");
      return fails;
    },
  },
  {
    id: "kr-kids-tv",
    q: "适合12、13岁小朋友看的韩国电视剧",
    check: (r, rows) => {
      const fails = [];
      if (r.intent.kind !== "tv") fails.push(`kind=${r.intent.kind}`);
      if (!r.intent.familyFriendly) fails.push("not family");
      if (!rows.length) fails.push("empty");
      if (rows.some((x) => x.kind !== "tv")) fails.push("non-tv");
      if (rows.some((x) => x.form === "动画" || (x.genres || "").includes("动画"))) fails.push("animation");
      if (!rows.every((x) => /韩国|Korea/i.test(x.place || ""))) {
        fails.push(`non-KR: ${rows.map((x) => x.place).join("|")}`);
      }
      return fails;
    },
  },
  {
    id: "kids-movie-no-anim",
    q: "适合12、13岁小朋友看的优秀电影，不要动画片，更倾向悬疑 科幻 动作片",
    check: (r, rows) => {
      const fails = [];
      if (r.intent.kind !== "movie") fails.push(`kind=${r.intent.kind}`);
      if (!rows.length) fails.push("empty");
      if (rows.some((x) => x.form === "动画" || /\b动画\b|动画/.test(x.genres || ""))) fails.push("has animation");
      if (!["悬疑", "科幻", "动作"].every((g) => r.intent.genresInclude.includes(g))) {
        fails.push(`genresInclude=${r.intent.genresInclude}`);
      }
      if (!r.intent.genresExclude.includes("动画")) fails.push("anim not excluded");
      // 「更倾向」→ LLM should say any (OR); still no pure animation.
      if (r.intent.genresMatch !== "any") fails.push(`genresMatch=${r.intent.genresMatch}`);
      return fails;
    },
  },
  {
    id: "kids-movie-default-anim-ok",
    q: "适合12、13岁小朋友看的优秀电影",
    check: (r, rows) => {
      const fails = [];
      if (r.intent.kind !== "movie") fails.push(`kind=${r.intent.kind}`);
      if (!rows.length) fails.push("empty");
      return fails;
    },
  },
  {
    id: "us-mystery-tv",
    q: "美剧悬疑",
    check: (r, rows) => {
      const fails = [];
      if (r.intent.kind !== "tv") fails.push(`kind=${r.intent.kind}`);
      if (!rows.every((x) => /美国|USA|United States/i.test(x.place || ""))) {
        fails.push(`non-US: ${rows.map((x) => x.place).join("|")}`);
      }
      return fails;
    },
  },
  {
    id: "jp-tv",
    q: "日剧",
    check: (r, rows) => {
      const fails = [];
      if (r.intent.kind !== "tv") fails.push(`kind=${r.intent.kind}`);
      if (rows.length && !rows.every((x) => /日本|Japan/i.test(x.place || ""))) {
        fails.push(`non-JP: ${rows.map((x) => x.place).join("|")}`);
      }
      return fails;
    },
  },
  {
    id: "uk-tv",
    q: "英剧",
    check: (r, rows) => {
      const fails = [];
      if (r.intent.kind !== "tv") fails.push(`kind=${r.intent.kind}`);
      if (rows.length && !rows.every((x) => /英国|UK|United Kingdom|Britain/i.test(x.place || ""))) {
        fails.push(`non-UK: ${rows.map((x) => x.place).join("|")}`);
      }
      return fails;
    },
  },
  {
    id: "hk-tv",
    q: "港剧",
    check: (r, rows) => {
      const fails = [];
      if (r.intent.kind !== "tv") fails.push(`kind=${r.intent.kind}`);
      if (rows.length && !rows.every((x) => /香港|Hong Kong/i.test(x.place || ""))) {
        fails.push(`non-HK: ${rows.map((x) => x.place).join("|")}`);
      }
      return fails;
    },
  },
  {
    id: "tw-tv",
    q: "台剧",
    check: (r, rows) => {
      const fails = [];
      if (r.intent.kind !== "tv") fails.push(`kind=${r.intent.kind}`);
      // May be empty in catalog — must not spill to US.
      if (rows.some((x) => /美国|韩国|日本|英国/.test(x.place || ""))) fails.push("foreign spill");
      if (rows.length && !rows.every((x) => /台湾|Taiwan/i.test(x.place || ""))) {
        fails.push(`non-TW: ${rows.map((x) => x.place).join("|")}`);
      }
      return fails;
    },
  },
  {
    id: "scifi-movie",
    q: "最好的科幻电影",
    check: (r, rows) => {
      const fails = [];
      if (r.intent.kind !== "movie") fails.push(`kind=${r.intent.kind}`);
      if (!r.intent.genresInclude.includes("科幻")) fails.push(`inc=${r.intent.genresInclude}`);
      return fails;
    },
  },
  {
    id: "scifi-action-and",
    q: "经典科幻动作片",
    check: (r, rows) => {
      const fails = [];
      if (!r.intent.genresInclude.includes("科幻") || !r.intent.genresInclude.includes("动作")) {
        fails.push(`genres=${r.intent.genresInclude}`);
      }
      if (r.intent.genresMatch !== "all") fails.push(`genresMatch=${r.intent.genresMatch}`);
      if (rows.length < 8) fails.push(`expected full page, got ${rows.length} (cand=${r.meta?.candidateCount})`);
      if ((r.meta?.candidateCount ?? 0) < 20) fails.push(`pool too small: ${r.meta?.candidateCount}`);
      for (const x of rows) {
        const gs = x.genres || "";
        if (!gs.includes("科幻") || !gs.includes("动作")) fails.push(`${x.title}[${gs}]`);
      }
      return fails;
    },
  },
  {
    id: "kitano",
    q: "北野武导演的电影",
    check: (r, rows) => {
      const fails = [];
      if (r.intent.familyFriendly) fails.push("false family");
      if (!r.intent.keywords.some((k) => /北野武/.test(k))) fails.push(`kw=${r.intent.keywords}`);
      if (!rows.length) fails.push("empty");
      if (r.meta?.base !== "person" && !r.meta?.entityLocked) fails.push(`base=${r.meta?.base}`);
      return fails;
    },
  },
  {
    id: "rohmer",
    q: "侯麦的电影",
    check: (r, rows) => {
      const fails = [];
      const people = r.intent.focus?.people ?? [];
      if (!people.some((p) => /侯麦|Rohmer/i.test(p.name)) && !r.intent.keywords.some((k) => /侯麦|Rohmer/i.test(k))) {
        fails.push(`focus=${JSON.stringify(people)} kw=${r.intent.keywords}`);
      }
      if (!rows.length) fails.push("empty");
      if (r.meta?.base !== "person" && !r.meta?.entityLocked) fails.push(`base=${r.meta?.base}`);
      if (rows.some((x) => /断背山|寄生虫|少年时代|角斗士/.test(x.title || ""))) {
        fails.push("prestige spill");
      }
      return fails;
    },
  },
  {
    id: "cn-movie",
    q: "国产电影",
    check: (r, rows) => {
      const fails = [];
      if (r.intent.kind !== "movie") fails.push(`kind=${r.intent.kind}`);
      if (rows.length && !rows.every((x) => /中国大陆|Mainland/i.test(x.place || ""))) {
        fails.push(`non-CN: ${[...new Set(rows.map((x) => x.place))].join("|")}`);
      }
      return fails;
    },
  },
  {
    id: "kr-mystery-tv",
    q: "韩国悬疑剧",
    check: (r, rows) => {
      const fails = [];
      if (r.intent.kind !== "tv") fails.push(`kind=${r.intent.kind}`);
      if (!rows.every((x) => /韩国|Korea/i.test(x.place || ""))) {
        fails.push(`non-KR: ${rows.map((x) => x.place).join("|")}`);
      }
      return fails;
    },
  },
  {
    id: "cop-crime-any",
    q: "警匪片",
    check: (r, rows) => {
      const fails = [];
      if (!r.intent.genresInclude.includes("犯罪") && !r.intent.genresInclude.includes("动作")) {
        fails.push(`genres=${r.intent.genresInclude}`);
      }
      if (!rows.length) fails.push("empty");
      if (r.meta?.base === "person" || r.meta?.base === "work") fails.push(`bad base=${r.meta?.base}`);
      return fails;
    },
  },
  {
    id: "quiet-bedtime-mood",
    q: "安静适合睡觉前看的电影",
    check: (r, rows) => {
      const fails = [];
      if (r.meta?.base === "person" || r.meta?.entityLocked) {
        fails.push(`mood treated as entity base=${r.meta?.base}`);
      }
      if ((r.intent?.focus?.people ?? []).length) {
        fails.push(`people=${JSON.stringify(r.intent.focus.people)}`);
      }
      if (!rows.length) fails.push("empty");
      if (r.emptyReason || r.meta?.emptyReason) {
        fails.push(`emptyReason=${r.emptyReason || r.meta?.emptyReason}`);
      }
      return fails;
    },
  },
  {
    id: "class-decade-genre",
    q: "90年代警匪片",
    check: (r, rows) => {
      const fails = [];
      if (r.intent.yearMin !== 1990 || r.intent.yearMax !== 1999) {
        fails.push(`year=${r.intent.yearMin}-${r.intent.yearMax}`);
      }
      if (!r.intent.genresInclude.includes("犯罪")) fails.push(`genres=${r.intent.genresInclude}`);
      if (!rows.length) fails.push("empty");
      const years = (r.items || []).map((it) => it.year);
      if (years.some((y) => y == null || y < 1990 || y > 1999)) {
        fails.push(`years out of 1990s: ${years.join(",")}`);
      }
      return fails;
    },
  },
  {
    id: "class-family-crime-conflict",
    q: "适合12，3岁孩子看的90年代的优质警匪片",
    check: (r, rows) => {
      const fails = [];
      if (r.intent.yearMin !== 1990 || r.intent.yearMax !== 1999) {
        fails.push(`year=${r.intent.yearMin}-${r.intent.yearMax}`);
      }
      if (r.intent.ageMax !== 12 && r.intent.ageMax !== 13) {
        fails.push(`ageMax=${r.intent.ageMax}`);
      }
      if (!r.intent.genresInclude.includes("犯罪")) fails.push(`genres=${r.intent.genresInclude}`);
      if ((r.intent.genresExclude || []).includes("犯罪")) fails.push("crime hard-excluded");
      if (r.intent.constraintPlan && !r.intent.constraintPlan.locks?.crime) {
        fails.push("crime lock missing");
      }
      if (!rows.length) fails.push("empty");
      const banned = /指环王|七武士|热情如火/;
      if (rows.some((x) => banned.test(x.title || ""))) {
        fails.push(`banned titles: ${rows.map((x) => x.title).join(" · ")}`);
      }
      const years = (r.items || []).map((it) => it.year);
      if (years.some((y) => y == null || y < 1990 || y > 1999)) {
        fails.push(`years out of 1990s: ${years.join(",")}`);
      }
      const crimeHit = rows.filter((x) => (x.genres || "").includes("犯罪")).length;
      const actionOnly = rows.filter(
        (x) => (x.genres || "").includes("动作") && !(x.genres || "").includes("犯罪"),
      ).length;
      if (rows.length && crimeHit === 0 && actionOnly > 0) {
        fails.push("no crime bias (only pure action)");
      }
      return fails;
    },
  },
  {
    id: "like-parasite-lighter",
    q: "像寄生虫但更轻一点",
    check: (r, rows) => {
      const fails = [];
      const sim = r.intent.focus?.similarTo ?? [];
      if (!sim.some((t) => /寄生虫/.test(t))) fails.push(`similarTo=${JSON.stringify(sim)}`);
      if (!rows.length) fails.push("empty");
      if (rows.some((x) => x.title === "寄生虫")) fails.push("reference in results");
      if (r.meta?.base !== "similar") fails.push(`base=${r.meta?.base}`);
      return fails;
    },
  },
];

let failed = 0;
for (const c of CASES) {
  process.stdout.write(`· ${c.id} … `);
  try {
    const r = await recommendCatalog(db, c.q, { limit: 8, rerank: false });
    const rows = (r.items || []).map((it) => {
      const w = placeOf.get(it.id);
      return {
        place: w?.place ?? "",
        kind: w?.kind ?? it.kind,
        form: w?.form ?? it.form,
        genres: (it.genres || []).join("·"),
        title: it.titleZh,
      };
    });
    const fails = c.check(r, rows);
    if (fails.length) {
      failed += 1;
      console.log("FAIL");
      for (const f of fails) console.log("    -", f);
      console.log("    titles:", rows.map((x) => `${x.title}[${x.place}]`).join(" · "));
    } else {
      console.log(`OK (${rows.length})`);
    }
  } catch (e) {
    failed += 1;
    console.log("ERROR", e.message ?? e);
  }
}

console.log(failed ? `\n${failed} failed` : "\nall passed");
process.exit(failed ? 1 : 0);
