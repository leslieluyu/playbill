/**
 * Stage 1: NL → QuerySpec via deterministic extract + constrained self-query LLM.
 */
import { extractJsonObject, ollamaGenerate } from "./ollama.mjs";
import { buildConstraintPlan } from "./constraint-plan.mjs";
import {
  KID_EXCLUDE_GENRES,
  REGION_CUE_RE,
  canonicalizeGenres,
  canonicalizePlaces,
  detectGenresFromQuery,
  detectPlacesFromQuery,
  hasExplicitAllCue,
  hasExplicitAnyCue,
  isGenericGenrePhrase,
  normalizeOp,
} from "./vocab.mjs";

/**
 * @typedef {{ name: string, role: 'director'|'creator'|'cast'|'any' }} FocusPerson
 * @typedef {{
 *   kind: 'movie'|'tv'|'any',
 *   focus: { people: FocusPerson[], works: string[], similarTo: string[], themes: string[] },
 *   filters: {
 *     places: { op: 'all'|'any', values: string[] },
 *     genres: { op: 'all'|'any', values: string[] },
 *     genresExclude: string[],
 *     formsInclude: string[],
 *     ageMax: number|null,
 *     ageMin: number|null,
 *     familyFriendly: boolean,
 *     quality: 'high'|'any',
 *     yearMin: number|null,
 *     yearMax: number|null,
 *   },
 *   semanticQuery: string,
 *   notes: string,
 *   rawModel: string,
 *   constraintPlan?: import("./constraint-plan.mjs").ConstraintPlan,
 * }} QuerySpec
 */

function emptySpec() {
  return {
    kind: "any",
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
  };
}

export function cleanSimilarTitle(raw) {
  let t = String(raw ?? "").trim();
  t = t.replace(/^[《「『]|[》」』]$/g, "");
  t = t.replace(/^(?:有点)?像|类似[于]?/u, "");
  t = t.replace(/(但|卻|却).*$/u, "");
  t = t.replace(/(更轻|更重|更暗|更狠|轻松|一点|一些|的电影|的片子|的影片).*$/u, "");
  t = t.replace(/(这部|那部|电影|片子|影片|剧)$/u, "").trim();
  return t;
}

export function extractSimilarTitles(query) {
  const out = [];
  const q = String(query);
  for (const re of [
    /像[《「]?([^》」的但更，,。\s]{1,20})[》」]?/,
    /类似[于]?[《「]?([^》」的但更，,。\s]{1,20})[》」]?/,
    /有点像[《「]?([^》」的但更，,。\s]{1,20})[》」]?/,
  ]) {
    const m = q.match(re);
    if (m?.[1]) {
      const t = cleanSimilarTitle(m[1]);
      if (t.length >= 1) out.push(t);
    }
  }
  return [...new Set(out)];
}

/** Mood / situational phrases that the「X的电影」regex loves to swallow as "names". */
const PERSON_NAME_REJECT_RE =
  /适合|睡觉|睡前|安静|好看|推荐|下雨|雨天|晚上|周末|轻松|治愈|压抑|温馨|温暖|沉闷|一点|一些|比较|非常|特别|可以|能够|孩子|儿童|小朋友|朋友|一起|观看|剧情|氛围|感觉|想看|想找|假期|睡|床|沙发|无聊|解压|放松|安静|吵闹|刺激|恐怖|吓人|搞笑|感人|催泪|经典|优秀|佳片|最好|高分|优质|警匪|悬疑|科幻|动作|家庭|合家欢|亲子/;

function looksLikePersonName(name) {
  const n = String(name ?? "").trim();
  if (n.length < 2 || n.length > 16) return false;
  if (/^(像|类似|有点像|那种|比较|更|不要|适合)/.test(n)) return false;
  if (/但|更轻|更重|一点|一些|好看|推荐|警匪|悬疑|科幻|动作/.test(n)) return false;
  if (PERSON_NAME_REJECT_RE.test(n)) return false;
  // 「安静适合睡觉前看」等氛围句：纯中文且偏长，几乎不可能是人名。
  // 真实中文导演名多为 2–4 字；带「·」的译名可更长。
  const cjkOnly = /^[\u4e00-\u9fff]+$/.test(n);
  if (cjkOnly && n.length > 4) return false;
  if (isGenericGenrePhrase(n)) return false;
  return true;
}

function detectMoodThemes(query) {
  const q = String(query ?? "");
  /** @type {string[]} */
  const themes = [];
  if (/睡觉|睡前|入睡|助眠|床上|躺着/.test(q)) themes.push("睡觉前");
  if (/安静|宁静|平静|舒缓|放松|解压|低刺激/.test(q)) themes.push("安静");
  if (/治愈|温馨|温暖|柔和/.test(q)) themes.push("治愈");
  if (/轻松|轻快|不沉重|不要沉重/.test(q)) themes.push("轻松");
  if (/压抑|沉重|黑暗|阴郁/.test(q) && !/不要|别|别太|不那么/.test(q)) themes.push("沉重");
  if (/雨天|下雨/.test(q)) themes.push("雨天");
  return themes;
}

/** Deterministic cues from the user string — authoritative over LLM guesses. */
export function deterministicExtract(query) {
  const q = String(query ?? "");
  /** @type {ReturnType<typeof emptySpec>} */
  const det = emptySpec();

  if (/电影|片子|影片|电影片/.test(q) && !/电视剧|剧集|美剧|韩剧|日剧|英剧|国剧|港剧|台剧/.test(q)) {
    det.kind = "movie";
  } else if (/剧集|电视剧|[美韩日英港台国]剧|连续剧/.test(q)) {
    det.kind = "tv";
  }

  det.focus.similarTo = extractSimilarTitles(q);
  if (det.focus.similarTo.length) {
    if (/更轻|轻松|轻快|温馨|可爱|治愈/.test(q)) det.focus.themes.push("更轻");
    if (/更暗|更狠|更沉重|更压抑|黑暗/.test(q)) det.focus.themes.push("更暗");
  }

  if (!det.focus.similarTo.length) {
    const dir = q.match(/([\u4e00-\u9fffA-Za-z·\.]{2,16}?)(?:导演|執導|执导)/);
    // Prefer short person-like captures before「的电影」; long mood phrases fail looksLikePersonName.
    const of = q.match(/([\u4e00-\u9fffA-Za-z·\.]{2,12}?)的(?:电影|片子|影片|作品|剧)/);
    const name = (dir?.[1] || of?.[1] || "").trim();
    if (looksLikePersonName(name) && !isGenericGenrePhrase(name) && !/^像/.test(name)) {
      det.focus.people.push({ name, role: "director" });
    }
  }

  for (const t of detectMoodThemes(q)) {
    if (!det.focus.themes.includes(t)) det.focus.themes.push(t);
  }

  det.filters.genres.values = detectGenresFromQuery(q);
  det.filters.places.values = detectPlacesFromQuery(q);

  if (hasExplicitAnyCue(q)) det.filters.genres.op = "any";
  else if (hasExplicitAllCue(q) || det.filters.genres.values.length > 1) det.filters.genres.op = "all";
  else det.filters.genres.op = det.filters.genres.values.length > 1 ? "any" : "all";

  // Compound single-token expansions (警匪→2 genres) default to any unless 同时.
  if (/警匪|刑侦|罪案/.test(q) && !hasExplicitAllCue(q)) det.filters.genres.op = "any";
  if (/科幻.*动作|动作.*科幻/.test(q) && !hasExplicitAnyCue(q)) det.filters.genres.op = "all";

  const kidCue =
    /(\d+\s*[-~～到至]?\s*\d*\s*岁)|孩子|儿童|小朋友|青少年|亲子|合家欢|带小孩|kids?\b|children\b|teens?\b/i.test(
      q,
    );
  const familyAllCue = /全家|合家欢|亲子/.test(q);
  det.filters.familyFriendly = kidCue || familyAllCue;
  if (det.filters.familyFriendly) {
    // Prefer range (12、13岁 / 12，3岁) before bare「N岁」so「12，3岁」≠ ageMax=3.
    const range = q.match(/(\d{1,2})\s*[,，、\-–~～到至]\s*(\d{1,2})\s*岁/);
    if (range) {
      det.filters.ageMax = Math.max(Number(range[1]), Number(range[2]));
    } else {
      const m = q.match(/(\d{1,2})\s*岁/);
      if (m) det.filters.ageMax = Number(m[1]);
    }
  }

  // Decade / year window: 「90年代」「1990年代」「1990s」→ hard yearMin/yearMax.
  const decade4 = q.match(/(?:公元)?(19|20)(\d0)\s*年代/);
  const decade2 = q.match(/(?<!\d)(\d{2})\s*年代/);
  const decadeEn = q.match(/\b((?:19|20)\d0)s\b/i);
  if (decade4) {
    const y = Number(`${decade4[1]}${decade4[2]}`);
    det.filters.yearMin = y;
    det.filters.yearMax = y + 9;
  } else if (decadeEn) {
    const y = Number(decadeEn[1]);
    det.filters.yearMin = y;
    det.filters.yearMax = y + 9;
  } else if (decade2) {
    const yy = Number(decade2[1]);
    // 00–20 → 2000s–2020s; 30–90 → 1930s–1990s
    const y = yy <= 20 ? 2000 + yy : 1900 + yy;
    det.filters.yearMin = y;
    det.filters.yearMax = y + 9;
  } else {
    const span = q.match(/((?:19|20)\d{2})\s*[-–~～到至]\s*((?:19|20)\d{2})/);
    if (span) {
      det.filters.yearMin = Math.min(Number(span[1]), Number(span[2]));
      det.filters.yearMax = Math.max(Number(span[1]), Number(span[2]));
    }
  }

  const noAnim = /不要动画|别(?:要)?动画|非动画|不要卡通|no\s*animation|live[\s-]?action/i.test(q);
  const wantAnim = /动画|卡通/.test(q) && !noAnim;
  if (noAnim) det.filters.genresExclude.push("动画");
  if (wantAnim && !det.filters.genres.values.includes("动画")) det.filters.genres.values.push("动画");

  if (/优秀|经典|佳片|最好|高分|优质/.test(q)) det.filters.quality = "high";

  // Semantic query: strip structural cues, keep mood/content words.
  let semantic = q
    .replace(/像[《「]?[^》」的但更，,。\s]{1,20}[》」]?/g, " ")
    .replace(/类似[于]?[《「]?[^》」的但更，,。\s]{1,20}[》」]?/g, " ")
    .replace(/(导演|執導|执导|的电影|的片子|的影片|电影|电视剧|剧集)/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (det.focus.similarTo.length) {
    const tone = det.focus.themes.join(" ");
    semantic = `类似 ${det.focus.similarTo.join(" ")} ${tone}`.trim();
  }
  det.semanticQuery = semantic || q;

  return det;
}

async function llmSelfQuery(query) {
  const prompt = `你是片库推荐的 self-query 解析器。只输出一个 JSON（不要 markdown），字段必须落在白名单内：
{"kind":"movie|tv|any","people":[{"name":"…","role":"director|cast|any"}],"works":[],"similar_to":[],"themes":[],"places":[],"genres":[],"genres_op":"all|any","genres_exclude":[],"age_max":null,"family_friendly":false,"quality":"high|any","semantic_query":"用于情节语义检索的短句","notes":"一句话"}

规则：
- genres 只能用：剧情/喜剧/爱情/犯罪/惊悚/历史/战争/悬疑/冒险/奇幻/动作/纪录/音乐/恐怖/科幻/家庭/西部/动画/儿童。用户说「警匪」请填 ["犯罪","动作"]。
- places 只能用：中国大陆/中国香港/中国台湾/华语/韩国/日本/美国/英国。未提地区则 []。
- 「像X但更轻」→ similar_to=["X"], themes=["更轻"], people/works=[]。
- 导演/演员名 → people；具体要这部片 → works。不要把类型词当片名。
- 氛围/场景描述（安静、睡觉前、雨天、治愈、轻松…）→ themes，people/works 必须 []。绝不要把「安静适合睡觉前看」一类短语当人名。
- semantic_query：去掉人名/硬类型后的氛围描述，供情节检索；可与原句接近。
- 跨条件默认 AND；「更倾向/或」→ genres_op=any；「科幻动作」→ genres=["科幻","动作"], genres_op=all。

用户：${query}`;

  try {
    const raw = await ollamaGenerate(prompt, { temperature: 0.05, numPredict: 400 });
    return { raw, parsed: extractJsonObject(raw) };
  } catch {
    return { raw: "", parsed: {} };
  }
}

function mergeSpecs(query, det, llmParsed, rawModel) {
  const spec = emptySpec();
  spec.rawModel = rawModel;
  const p = llmParsed && typeof llmParsed === "object" ? llmParsed : {};

  // Kind: det wins if set.
  if (det.kind !== "any") spec.kind = det.kind;
  else if (p.kind === "movie" || p.kind === "tv") spec.kind = p.kind;

  // Similar / people / works — det similar wins and clears people/works.
  spec.focus.similarTo = [...det.focus.similarTo];
  for (const t of p.similar_to ?? p.similarTo ?? []) {
    const s = cleanSimilarTitle(t);
    if (s.length >= 1 && !spec.focus.similarTo.includes(s)) spec.focus.similarTo.push(s);
  }

  if (spec.focus.similarTo.length) {
    spec.focus.people = [];
    spec.focus.works = [];
  } else {
    spec.focus.people = [...det.focus.people];
    for (const person of p.people ?? []) {
      const name = String(person?.name ?? person ?? "").trim();
      if (!looksLikePersonName(name)) continue;
      if (spec.focus.people.some((x) => x.name === name)) continue;
      const roleRaw = String(person?.role ?? "director").toLowerCase();
      const role =
        roleRaw === "cast" || roleRaw === "creator" || roleRaw === "any" ? roleRaw : "director";
      spec.focus.people.push({ name, role });
    }
    for (const w of [...(det.focus.works || []), ...(p.works ?? [])]) {
      const t = cleanSimilarTitle(w);
      if (t.length < 2 || isGenericGenrePhrase(t)) continue;
      if (!spec.focus.works.includes(t)) spec.focus.works.push(t);
    }
  }

  spec.focus.themes = [...det.focus.themes];
  for (const t of p.themes ?? []) {
    const s = String(t ?? "").trim();
    if (s.length >= 2 && !spec.focus.themes.includes(s) && !/^像/.test(s)) {
      spec.focus.themes.push(s);
    }
  }

  // Genres: whitelist only; det ∪ llm
  const llmGenres = canonicalizeGenres(p.genres ?? p.genres_include ?? []);
  const detGenres = canonicalizeGenres(det.filters.genres.values);
  spec.filters.genres.values = [...new Set([...detGenres, ...llmGenres])];
  // Prefer det op when det found genres.
  if (detGenres.length) spec.filters.genres.op = det.filters.genres.op;
  else spec.filters.genres.op = normalizeOp(p.genres_op ?? p.genres_match, "all");

  // Places: only if region cue in query
  const llmPlaces = canonicalizePlaces(p.places ?? p.places_include ?? []);
  const detPlaces = canonicalizePlaces(det.filters.places.values);
  if (REGION_CUE_RE.test(query)) {
    spec.filters.places.values = [...new Set([...detPlaces, ...llmPlaces])];
  } else {
    spec.filters.places.values = [];
  }
  spec.filters.places.op = "all";

  spec.filters.genresExclude = canonicalizeGenres([
    ...det.filters.genresExclude,
    ...(p.genres_exclude ?? []),
  ]);

  const family =
    det.filters.familyFriendly ||
    Boolean(p.family_friendly) &&
      /(\d+\s*岁)|孩子|儿童|小朋友|青少年|亲子|合家欢|带小孩/i.test(query);
  spec.filters.familyFriendly = family;
  spec.filters.ageMax = family
    ? det.filters.ageMax ??
      (p.age_max == null || p.age_max === "" ? null : Number(p.age_max))
    : null;
  if (family && !Number.isFinite(spec.filters.ageMax)) spec.filters.ageMax = null;

  // Deterministic decade wins; LLM year hints only if det left them null.
  const llmYearMin = p.year_min ?? p.yearMin;
  const llmYearMax = p.year_max ?? p.yearMax;
  spec.filters.yearMin =
    det.filters.yearMin ??
    (llmYearMin == null || llmYearMin === "" ? null : Number(llmYearMin));
  spec.filters.yearMax =
    det.filters.yearMax ??
    (llmYearMax == null || llmYearMax === "" ? null : Number(llmYearMax));
  if (!Number.isFinite(spec.filters.yearMin)) spec.filters.yearMin = null;
  if (!Number.isFinite(spec.filters.yearMax)) spec.filters.yearMax = null;

  // Kid sensitive genres are SOFT (ConstraintPlan), not hard excludes.
  spec.filters.genresExclude = spec.filters.genresExclude.filter(
    (g) => !KID_EXCLUDE_GENRES.includes(g),
  );

  spec.filters.quality = det.filters.quality === "high" || p.quality !== "any" ? "high" : "any";

  // Family queries: only keep genres the user actually named (LLM loves inventing 家庭/动画).
  if (family) {
    const mentioned = detectGenresFromQuery(query);
    if (mentioned.length) {
      spec.filters.genres.values = mentioned;
      if (hasExplicitAnyCue(query) || mentioned.length > 1) {
        spec.filters.genres.op = hasExplicitAllCue(query) ? "all" : "any";
      }
      // Re-apply 警匪 op after overwrite.
      if (/警匪|刑侦|罪案/.test(query) && !hasExplicitAllCue(query)) {
        spec.filters.genres.op = "any";
      }
    } else if (spec.kind === "tv") {
      spec.filters.genres.values = [];
    } else if (!spec.filters.genresExclude.includes("动画")) {
      spec.filters.genres.values = ["动画", "家庭", "冒险", "奇幻", "喜剧"];
      spec.filters.genres.op = "any";
    } else {
      spec.filters.genres.values = [];
    }
  }

  // Live-action TV: never require 动画.
  if (spec.kind === "tv") {
    spec.filters.genres.values = spec.filters.genres.values.filter((g) => g !== "动画");
    if (!spec.filters.genresExclude.includes("动画")) spec.filters.genresExclude.push("动画");
  }

  // People focus: strip invented places/genres unless the user actually said them.
  if (spec.focus.people.length) {
    if (!REGION_CUE_RE.test(query)) spec.filters.places.values = [];
    const mentioned = detectGenresFromQuery(query);
    spec.filters.genres.values = mentioned;
    if (!mentioned.length) spec.filters.genres.op = "all";
  }

  const llmSemantic = String(p.semantic_query ?? p.semanticQuery ?? "").trim();
  spec.semanticQuery = llmSemantic || det.semanticQuery || query;
  spec.notes = String(p.notes ?? "").trim();

  return spec;
}

export function specToPublicIntent(spec) {
  const keywords = [
    ...spec.focus.people.map((p) => p.name),
    ...spec.focus.works,
    ...spec.focus.similarTo.map((t) => `像${t}`),
    ...spec.focus.themes,
  ];
  return {
    kind: spec.kind,
    ageMax: spec.filters.ageMax,
    ageMin: spec.filters.ageMin,
    familyFriendly: spec.filters.familyFriendly,
    placesInclude: spec.filters.places.values,
    genresInclude: spec.filters.genres.values,
    genresMatch: spec.filters.genres.op,
    genresExclude: spec.filters.genresExclude,
    formsInclude: spec.filters.formsInclude,
    moods: spec.focus.themes.slice(0, 4),
    quality: spec.filters.quality,
    yearMin: spec.filters.yearMin,
    yearMax: spec.filters.yearMax,
    keywords,
    focus: spec.focus,
    semanticQuery: spec.semanticQuery,
    notes: spec.notes,
    constraintPlan: spec.constraintPlan ?? null,
  };
}

export function summarizeIntent(intent) {
  const parts = [];
  if (intent.kind === "movie") parts.push("电影");
  else if (intent.kind === "tv") parts.push("剧集");
  else parts.push("影视");
  if (intent.focus?.people?.length) {
    parts.push(intent.focus.people.map((p) => p.name).slice(0, 2).join("、"));
  }
  if (intent.focus?.similarTo?.length) {
    parts.push(`像${intent.focus.similarTo.slice(0, 2).join("、")}`);
  } else if (intent.focus?.works?.length) {
    parts.push(intent.focus.works.slice(0, 2).join("、"));
  }
  if (intent.focus?.themes?.length) parts.push(intent.focus.themes.slice(0, 2).join("、"));
  if (intent.placesInclude?.length) parts.push(intent.placesInclude.slice(0, 3).join("/"));
  if (intent.ageMax != null) {
    const lo = intent.ageMin != null ? `${intent.ageMin}–${intent.ageMax}` : `≤${intent.ageMax}`;
    parts.push(`适合${lo}岁`);
  }
  if (intent.familyFriendly) parts.push("家庭向");
  if (intent.yearMin != null || intent.yearMax != null) {
    const a = intent.yearMin ?? "…";
    const b = intent.yearMax ?? "…";
    parts.push(`${a}–${b}`);
  }
  if (intent.genresInclude?.length) {
    const join = (intent.genresMatch ?? "all") === "any" ? "/" : "+";
    parts.push(`类型${join === "+" ? "同时含" : "含"}${intent.genresInclude.slice(0, 4).join(join)}`);
  }
  return parts.join(" · ") || "通用推荐";
}

export async function parseQuerySpec(query) {
  const det = deterministicExtract(query);
  const { raw, parsed } = await llmSelfQuery(query);
  const spec = mergeSpecs(query, det, parsed, raw);
  buildConstraintPlan(query, spec);
  return spec;
}

/** @deprecated alias */
export async function parseRecommendIntent(query) {
  const spec = await parseQuerySpec(query);
  return { ...specToPublicIntent(spec), _spec: spec, rawModel: spec.rawModel };
}
