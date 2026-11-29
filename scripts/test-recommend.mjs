#!/usr/bin/env node
/**
 * Typical recommend API cases (intent + catalog). Run against a live server:
 *   PLAYBILL_PORT=8798 npm run dev:serve   # other terminal
 *   node --no-warnings scripts/test-recommend.mjs
 * Or in-process (default): uses db + ollama directly.
 *
 * Env:
 *   RECOMMEND_BASE=http://127.0.0.1:8798  — hit HTTP API instead of in-process
 *   RECOMMEND_RERANK=1 — enable optional LLM rerank (default is heuristic)
 */
import { DatabaseSync } from "node:sqlite";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { recommendCatalog } from "../server/recommend.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const DB_PATH = process.env.PLAYBILL_DB ?? path.join(ROOT, "db/playbill.db");
const BASE = process.env.RECOMMEND_BASE || "";
const RERANK = process.env.RECOMMEND_RERANK === "1";

/** @type {{ id: string, q: string, expect: (r: any) => string[] }} */
const CASES = [
  {
    id: "kids-12-13",
    q: "适合12、13岁小朋友看的优秀电影",
    expect: (r) => {
      const fails = [];
      if (!r.intent?.familyFriendly) fails.push("intent.familyFriendly should be true");
      if (r.intent?.ageMax == null || r.intent.ageMax > 16) fails.push(`ageMax expected ~13, got ${r.intent?.ageMax}`);
      if (r.intent?.kind !== "movie" && r.intent?.kind !== "any") fails.push(`kind=${r.intent?.kind}`);
      if (!r.items?.length) fails.push("no items");
      const adultish = (r.items ?? []).filter((it) =>
        (it.genres ?? []).some((g) => g === "恐怖"),
      );
      if (adultish.length) fails.push(`horror in results: ${adultish.map((x) => x.titleZh).join(",")}`);
      return fails;
    },
  },
  {
    id: "family-animation",
    q: "和孩子一起看的动画电影，不要太幼齿",
    expect: (r) => {
      const fails = [];
      if (!r.intent?.familyFriendly) fails.push("familyFriendly");
      const anim = (r.items ?? []).filter((it) => it.form === "动画" || (it.genres ?? []).includes("动画"));
      if (r.items?.length && anim.length === 0) fails.push("expected some animation");
      return fails;
    },
  },
  {
    id: "quiet-bedtime",
    q: "安静一点、适合睡觉前看的电影",
    expect: (r) => {
      const fails = [];
      if (r.intent?.familyFriendly) fails.push("should NOT mark family_friendly for bedtime mood");
      if (!r.items?.length) fails.push("no items");
      return fails;
    },
  },
  {
    id: "like-parasite-lighter",
    q: "像《寄生虫》但不要那么压抑",
    expect: (r) => {
      const fails = [];
      if (r.intent?.familyFriendly) fails.push("should NOT mark family_friendly for 寄生虫-like");
      if (!r.items?.length) fails.push("no items");
      return fails;
    },
  },
  {
    id: "scifi-best",
    q: "最好的科幻片",
    expect: (r) => {
      const fails = [];
      if (!r.intent?.genresInclude?.includes("科幻") && !(r.intent?.keywords ?? []).some((k) => /科幻|sci/i.test(k))) {
        fails.push(`expected 科幻 in intent, got ${JSON.stringify(r.intent?.genresInclude)}`);
      }
      if (!r.items?.length) fails.push("no items");
      return fails;
    },
  },
  {
    id: "jp-tearjerker-warm",
    q: "日剧，催泪但结局温暖",
    expect: (r) => {
      const fails = [];
      if (r.intent?.kind !== "tv" && r.intent?.kind !== "any") fails.push(`kind should lean tv, got ${r.intent?.kind}`);
      return fails;
    },
  },
  {
    id: "director-kitano",
    q: "北野武导演的电影",
    expect: (r) => {
      const fails = [];
      if (r.intent?.familyFriendly) fails.push("director query should not be family_friendly");
      const kw = (r.intent?.keywords ?? []).join(" ");
      if (!/北野武|Takeshi|Kitano/i.test(kw) && !(r.items ?? []).length) {
        fails.push("expected 北野武 keyword or filmography items");
      }
      return fails;
    },
  },
  {
    id: "family-comedy",
    q: "适合全家看的喜剧",
    expect: (r) => {
      const fails = [];
      if (!r.intent?.familyFriendly && !r.intent?.genresInclude?.includes("喜剧")) {
        fails.push("expected family or 喜剧");
      }
      if (r.intent?.kind === "tv") fails.push("全家喜剧应为 movie/any，不应强行 tv");
      return fails;
    },
  },
  {
    id: "en-rainy-sunday",
    q: "best movies for a quiet rainy Sunday",
    expect: (r) => {
      const fails = [];
      if (r.intent?.familyFriendly) fails.push("rainy Sunday is not family_friendly");
      if (!r.items?.length) fails.push("no items");
      return fails;
    },
  },
  {
    id: "empty-guard",
    q: "",
    expect: () => [], // handled by caller
    skipInProcess: true,
  },
];

async function runOne(c) {
  if (BASE) {
    const url = `${BASE.replace(/\/$/, "")}/api/recommend?q=${encodeURIComponent(c.q)}&limit=6${RERANK ? "&rerank=1" : ""}`;
    const res = await fetch(url);
    const body = await res.json();
    if (c.id === "empty-guard") {
      return { id: c.id, q: c.q, ok: res.status === 400, status: res.status, fails: res.status === 400 ? [] : ["expected 400"], body };
    }
    const fails = c.expect(body);
    return { id: c.id, q: c.q, ok: fails.length === 0 && res.ok, status: res.status, fails, body };
  }

  if (c.id === "empty-guard") {
    return { id: c.id, q: c.q, ok: true, status: 0, fails: [], body: { skipped: "in-process" } };
  }

  const db = new DatabaseSync(DB_PATH, { readOnly: true });
  try {
    const body = await recommendCatalog(db, c.q, { limit: 6, rerank: RERANK });
    const fails = c.expect(body);
    return { id: c.id, q: c.q, ok: fails.length === 0, status: 200, fails, body };
  } finally {
    db.close();
  }
}

function summarize(body) {
  if (!body?.items) return "";
  const intent = body.intent
    ? `kind=${body.intent.kind} age=${body.intent.ageMax ?? "-"} family=${body.intent.familyFriendly} g+=${(body.intent.genresInclude || []).join("/") || "-"}`
    : "";
  const items = body.items
    .slice(0, 4)
    .map((it) => `${it.titleZh}(${it.year})`)
    .join(" · ");
  return `${intent}\n    → ${items}`;
}

let failed = 0;
console.log(`recommend tests · ${BASE || "in-process"} · rerank=${RERANK} · model=${process.env.OLLAMA_RECOMMEND_MODEL || "qwen2.5:3b"}`);
for (const c of CASES) {
  if (!c.q && !BASE && c.skipInProcess) {
    console.log(`· ${c.id} SKIP (HTTP-only)`);
    continue;
  }
  process.stdout.write(`· ${c.id} … `);
  try {
    const r = await runOne(c);
    if (r.ok) {
      console.log(`OK (${r.body?.meta?.elapsedMs ?? "?"}ms)`);
      console.log(`    ${summarize(r.body)}`);
    } else {
      failed++;
      console.log(`FAIL`);
      for (const f of r.fails) console.log(`    - ${f}`);
      if (r.body?.intent) console.log(`    intent: ${JSON.stringify(r.body.intent)}`);
      if (r.body?.items) console.log(`    items: ${r.body.items.map((i) => i.titleZh).join(", ")}`);
      if (r.body?.error) console.log(`    error: ${r.body.error} ${r.body.detail ?? ""}`);
    }
  } catch (e) {
    failed++;
    console.log(`ERROR ${e.message ?? e}`);
  }
}

console.log(failed ? `\n${failed} failed` : "\nall passed");
process.exit(failed ? 1 : 0);
