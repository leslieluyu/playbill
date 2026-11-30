/**
 * Stage 4: Hybrid soft score — structured + semantic + light quality.
 * Must not enlarge the set.
 */
import { parentalScoreDelta, softMinAge } from "../../scripts/lib/parental.mjs";

/**
 * @param {object[]} rows
 * @param {import("./parse-intent.mjs").QuerySpec} spec
 * @param {{
 *   certByWork: Map<string, any[]>,
 *   focusWorkIds?: Set<string>,
 *   similarWorkIds?: Set<string>,
 *   semanticScores?: Map<string, number>,
 *   limit?: number,
 * }} ctx
 */
export function rankRows(rows, spec, ctx) {
  const filters = spec.filters;
  const plan = spec.constraintPlan ?? null;
  const softExclude = new Set(plan?.soft?.genresExcludeSoft ?? []);
  const excludeAnim = filters.genresExclude.includes("动画");
  const focusIds = ctx.focusWorkIds ?? new Set();
  const similarIds = ctx.similarWorkIds ?? new Set();
  const semanticScores = ctx.semanticScores ?? new Map();
  const certByWork = ctx.certByWork ?? new Map();
  const limit = ctx.limit ?? 80;
  const themes = spec.focus?.themes ?? plan?.soft?.themes ?? [];
  const wantLighter = themes.some((t) => /轻|松|愈|温/.test(t));
  const wantDarker = themes.some((t) => /暗|狠|沉|压/.test(t));
  const hasSemantic = semanticScores.size > 0;
  const wantCrime = Boolean(plan?.locks?.crime || filters.genres.values.includes("犯罪"));

  const ranked = rows
    .filter((r) => !similarIds.has(r.id))
    .map((r) => {
      const certs = certByWork.get(r.id) ?? [];
      const softAge = softMinAge(certs);
      // Prestige down-weighted so theme/semantic can win.
      let score = (r.list_count ?? 0) * 25;
      if (r.douban) score += r.douban * 4;
      if (r.imdb) score += r.imdb * 3;

      const gs = String(r.genres ?? "").split("·").filter(Boolean);
      let genreHits = 0;
      for (const g of filters.genres.values) if (gs.includes(g)) genreHits += 1;
      if (genreHits) score += 55 * genreHits + (genreHits > 1 ? 40 : 0);
      // 警匪-style any(犯罪|动作): prefer crime+action and crime-only over pure action epics.
      if (
        filters.genres.op === "any" &&
        filters.genres.values.includes("犯罪") &&
        filters.genres.values.includes("动作")
      ) {
        if (gs.includes("犯罪") && gs.includes("动作")) score += 90;
        else if (gs.includes("犯罪")) score += 45;
        else if (gs.includes("动作") && !gs.includes("犯罪")) score -= 25;
      }

      // Soft kid excludes (not hard-filtered): gentle penalty.
      for (const g of softExclude) {
        if (gs.includes(g)) score -= 55;
      }

      const sem = semanticScores.get(r.id) ?? 0;
      if (sem > 0) score += sem * (hasSemantic ? 220 : 0);

      if (focusIds.has(r.id)) score += 5000;

      if (filters.quality === "high") {
        if ((r.list_count ?? 0) >= 1 || (r.douban ?? 0) >= 7.5 || (r.imdb ?? 0) >= 7.5) {
          score += 20;
        }
      }

      if (wantLighter) {
        if (gs.includes("喜剧") || gs.includes("爱情") || gs.includes("家庭")) score += 70;
        if (gs.includes("剧情") && !gs.includes("犯罪") && !gs.includes("恐怖")) score += 25;
        if (gs.includes("犯罪") || gs.includes("恐怖") || gs.includes("战争")) score -= 90;
        if (gs.includes("惊悚") && !gs.includes("喜剧")) score -= 40;
      }
      if (wantDarker) {
        if (gs.includes("犯罪") || gs.includes("惊悚") || gs.includes("恐怖")) score += 60;
        if (gs.includes("喜剧") || gs.includes("家庭")) score -= 40;
      }

      if (filters.familyFriendly || plan?.soft?.familyFriendly) {
        if (!excludeAnim) {
          if (r.form === "动画" || gs.includes("动画")) score += 120;
          if (gs.includes("家庭") || gs.includes("儿童")) score += 90;
        } else if (r.form === "动画" || gs.includes("动画")) {
          score -= 200;
        }
        // Don't boost prestige fantasy/adventure over an explicit 警匪/犯罪 request.
        if (!wantCrime) {
          if (gs.includes("奇幻") || gs.includes("喜剧")) score += 35;
          if (gs.includes("冒险") && !gs.includes("战争") && !gs.includes("动作")) score += 25;
        }
        if (gs.includes("战争")) score -= 80;
        if (gs.includes("犯罪") && !wantCrime) score -= 80;
        score += parentalScoreDelta(filters.ageMax ?? plan?.soft?.ageMax, softAge);
      }

      return { ...r, score, _certs: certs, _softAge: softAge, _semantic: sem };
    })
    .sort((a, b) => b.score - a.score);

  return ranked.slice(0, limit);
}

export function heuristicReason(row, intentOrSpec) {
  const genresInclude =
    intentOrSpec.genresInclude ?? intentOrSpec.filters?.genres?.values ?? [];
  const genresExclude =
    intentOrSpec.genresExclude ?? intentOrSpec.filters?.genresExclude ?? [];
  const placesInclude =
    intentOrSpec.placesInclude ?? intentOrSpec.filters?.places?.values ?? [];
  const ageMax = intentOrSpec.ageMax ?? intentOrSpec.filters?.ageMax ?? null;
  const people = intentOrSpec.focus?.people?.map((p) => p.name) ?? [];
  const similarTo = intentOrSpec.focus?.similarTo ?? [];
  const themes = intentOrSpec.focus?.themes ?? intentOrSpec.moods ?? [];

  const bits = [];
  const gs = String(row.genres ?? "").split("·").filter(Boolean);
  const hitGenres = genresInclude.filter((g) => gs.includes(g));
  if (hitGenres.length) bits.push(`类型含${hitGenres.slice(0, 3).join("/")}`);
  if (similarTo.length) bits.push(`接近「${similarTo[0]}」`);
  if ((row._semantic ?? 0) > 0.02) bits.push("情节相近");
  if (themes.some((t) => /轻|松|愈/.test(t))) bits.push("偏轻松");
  if (people.length) bits.push(people[0]);
  if (placesInclude.includes("中国大陆") && /中国大陆/.test(String(row.place ?? ""))) {
    bits.push("中国大陆");
  }
  if (ageMax != null) {
    const age = row._softAge;
    if (age != null && age <= ageMax) bits.push(`分级约适合≤${ageMax}岁`);
    else if (age != null && age <= ageMax + 2) bits.push(`分级接近≤${ageMax}岁（软年龄约${age}）`);
    else bits.push(`面向≤${ageMax}岁筛选`);
  }
  if (genresExclude.includes("动画") && row.form !== "动画" && !gs.includes("动画")) {
    bits.push("非动画");
  }
  if (row.douban != null) bits.push(`豆瓣 ${row.douban}`);
  else if ((row.list_count ?? 0) >= 2) bits.push(`出现在 ${row.list_count} 个片单`);
  if (!bits.length) bits.push("片单启发式排序");
  return bits.join(" · ");
}

export function heuristicPick(intentOrSpec, candidates, limit) {
  return candidates.slice(0, limit).map((c) => ({
    ...c,
    reason: heuristicReason(c, intentOrSpec),
  }));
}
