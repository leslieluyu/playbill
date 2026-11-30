import { softMinAge } from "../../scripts/lib/parental.mjs";
import { extractPicks, ollamaGenerate } from "./ollama.mjs";
import { heuristicPick, heuristicReason } from "./rank.mjs";

function safeJsonParse(s) {
  try {
    return JSON.parse(s);
  } catch {
    return [];
  }
}

function presentParental(row) {
  const certs = row._certs ?? [];
  if (!certs.length) {
    return { softAgeApprox: null, certifications: [] };
  }
  return {
    softAgeApprox: row._softAge ?? softMinAge(certs),
    certifications: certs.map((c) => ({
      country: c.country,
      certification: c.certification,
      meaningZh: c.meaning_zh,
      meaningEn: c.meaning_en,
      ageApprox: c.age_approx,
      descriptors: c.descriptors ? safeJsonParse(c.descriptors) : [],
      note: c.note || null,
    })),
  };
}

export function present(row) {
  const lists = Array.isArray(row._lists) ? row._lists : [];
  return {
    id: row.id,
    kind: row.kind,
    titleZh: row.zh || row.en,
    titleEn: row.en,
    year: row.year_start,
    form: row.form,
    genres: row.genres ? String(row.genres).split("·").filter(Boolean) : [],
    lists,
    listCount: row.list_count ?? lists.length,
    douban: row.douban ?? null,
    imdb: row.imdb ?? null,
    poster: row.poster ?? null,
    href: row.kind === "tv" ? `/tvs/${row.id}/` : `/movies/${row.id}/`,
    reason: row.reason || null,
    score: row.score ?? null,
    parental: presentParental(row),
  };
}

/** Attach up to `limit` list chips per work (id + title). */
export function attachListLabels(db, rows, limit = 4) {
  if (!rows?.length) return rows;
  const ids = [...new Set(rows.map((r) => r.id).filter(Boolean))];
  if (!ids.length) return rows;
  /** @type {Map<string, { id: string, title: string }[]>} */
  const byWork = new Map();
  try {
    const ph = ids.map(() => "?").join(",");
    const found = db
      .prepare(
        `SELECT le.work_id, l.id AS list_id, l.title
         FROM list_entries le
         JOIN lists l ON l.id = le.list_id
         WHERE le.work_id IN (${ph})
         ORDER BY l.id`,
      )
      .all(...ids);
    for (const r of found) {
      const list = byWork.get(r.work_id) ?? [];
      if (list.length >= limit) continue;
      if (list.some((x) => x.id === r.list_id)) continue;
      list.push({ id: r.list_id, title: r.title });
      byWork.set(r.work_id, list);
    }
  } catch {
    /* lists table missing in tests */
  }
  for (const row of rows) {
    row._lists = byWork.get(row.id) ?? [];
  }
  return rows;
}

export function parentalMeta(intent, items) {
  const withCert = items.filter((it) => it.parental?.certifications?.length);
  return {
    available: withCert.length > 0,
    note:
      "字母级（如 PG-13）往往偏紧。这里给出多国分级与释义作详情；推荐只做软排序，不因单一字母一刀切。",
    requestedAgeMax: intent.ageMax,
    familyFriendly: intent.familyFriendly,
    itemsWithCerts: withCert.length,
  };
}

export async function ollamaPick(query, intent, candidates, limit) {
  if (!candidates.length) return [];
  const lines = candidates.slice(0, 36).map((c, i) => {
    const title = c.zh || c.en;
    const cert = (c._certs ?? [])
      .slice(0, 3)
      .map((x) => `${x.country}:${x.certification}`)
      .join(",") || "cert:?";
    return `${i + 1}. ${c.id} | ${title} (${c.year_start}) | ${c.kind} | ${c.form ?? ""} | ${c.genres ?? ""} | ${cert} | lists=${c.list_count} douban=${c.douban ?? "-"}`;
  });
  const prompt = `用户需求：${query}
解析：${intent.notes || JSON.stringify({ kind: intent.kind, ageMax: intent.ageMax, genres: intent.genresInclude })}
注意：分级字母往往偏紧，请结合多国分级与题材判断，不要只因 PG-13 就排除 12–13 岁向作品。

从下列候选中选出最合适的 ${limit} 部（必须只用给出的 id），只输出 JSON：
{"picks":[{"id":"tmdb-m-…","reason":"一句中文理由"}]}

候选：
${lines.join("\n")}`;

  try {
    const raw = await ollamaGenerate(prompt, { temperature: 0.2, numPredict: 900 });
    const rawPicks = extractPicks(raw);
    const byId = new Map(candidates.map((c) => [c.id, c]));
    const picks = [];
    for (const p of rawPicks) {
      const row = byId.get(p.id);
      if (!row) continue;
      picks.push({
        ...row,
        reason: String(p.reason ?? "").trim(),
      });
      if (picks.length >= limit) break;
    }
    if (!picks.length) throw new Error(`no valid picks from model (raw picks=${rawPicks.length})`);
    return picks;
  } catch (e) {
    console.error("[recommend] ollamaPick failed:", String(e?.message ?? e));
    return heuristicPick(intent, candidates, limit);
  }
}

export { heuristicPick, heuristicReason };
