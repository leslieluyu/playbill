/**
 * Free-text recommend over the Playbill catalog via local Ollama intent parse.
 * Parental certifications (multi-country) soft-rank kid queries; details are returned per item.
 */
import { searchCatalog } from "./search.mjs";
import {
  parentalScoreDelta,
  softMinAge,
  sortCertsForDisplay,
} from "../scripts/lib/parental.mjs";

const OLLAMA_HOST = process.env.OLLAMA_HOST || "http://127.0.0.1:11434";
const OLLAMA_MODEL = process.env.OLLAMA_RECOMMEND_MODEL || process.env.OLLAMA_MODEL || "qwen2.5:3b";

const GENRE_ALIASES = {
  drama: "剧情",
  comedy: "喜剧",
  romance: "爱情",
  crime: "犯罪",
  thriller: "惊悚",
  history: "历史",
  war: "战争",
  mystery: "悬疑",
  adventure: "冒险",
  fantasy: "奇幻",
  action: "动作",
  documentary: "纪录",
  music: "音乐",
  horror: "恐怖",
  scifi: "科幻",
  "sci-fi": "科幻",
  "science fiction": "科幻",
  family: "家庭",
  western: "西部",
  animation: "动画",
  kids: "儿童",
  剧情: "剧情",
  喜剧: "喜剧",
  爱情: "爱情",
  犯罪: "犯罪",
  惊悚: "惊悚",
  历史: "历史",
  战争: "战争",
  悬疑: "悬疑",
  冒险: "冒险",
  奇幻: "奇幻",
  动作: "动作",
  纪录: "纪录",
  纪录片: "纪录",
  音乐: "音乐",
  恐怖: "恐怖",
  科幻: "科幻",
  家庭: "家庭",
  西部: "西部",
  动画: "动画",
  儿童: "儿童",
};

const KID_EXCLUDE_GENRES = ["恐怖", "犯罪", "惊悚", "战争"];

/** Canonical place labels used in works.place / intent.placesInclude. */
const PLACE_ALIASES = {
  国产: "中国大陆",
  大陆: "中国大陆",
  内地: "中国大陆",
  国剧: "中国大陆",
  中国: "中国大陆",
  中国大陆: "中国大陆",
  mainland: "中国大陆",
  香港: "中国香港",
  港剧: "中国香港",
  中国香港: "中国香港",
  台湾: "中国台湾",
  台剧: "中国台湾",
  中国台湾: "中国台湾",
  华语: "华语",
  韩国: "韩国",
  韩剧: "韩国",
  korea: "韩国",
  "south korea": "韩国",
  日本: "日本",
  日剧: "日本",
  japan: "日本",
  美国: "美国",
  美剧: "美国",
  usa: "美国",
  "united states": "美国",
  英国: "英国",
  英剧: "英国",
  uk: "英国",
  britain: "英国",
  "united kingdom": "英国",
};

/** Match works.place for a canonical placesInclude token. */
const PLACE_MATCHERS = {
  中国大陆: /中国大陆|Mainland/i,
  中国香港: /中国香港|Hong Kong/i,
  中国台湾: /中国台湾|Taiwan/i,
  华语: /中国大陆|中国香港|中国台湾|China|Taiwan|Hong Kong/i,
  韩国: /韩国|Korea|South Korea/i,
  日本: /日本|Japan/i,
  美国: /美国|USA|United States|U\.S\./i,
  英国: /英国|UK|United Kingdom|Britain/i,
};

function normalizeGenre(g) {
  const raw = String(g ?? "").trim();
  if (!raw) return null;
  return GENRE_ALIASES[raw.toLowerCase()] ?? GENRE_ALIASES[raw] ?? raw;
}

function normalizePlace(p) {
  const raw = String(p ?? "").trim();
  if (!raw) return null;
  return PLACE_ALIASES[raw.toLowerCase()] ?? PLACE_ALIASES[raw] ?? raw;
}

function extractJsonValue(text) {
  const s = String(text ?? "").trim();
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const body = fence ? fence[1].trim() : s;
  const objStart = body.indexOf("{");
  const arrStart = body.indexOf("[");
  let start = -1;
  let end = -1;
  if (arrStart >= 0 && (objStart < 0 || arrStart < objStart)) {
    start = arrStart;
    end = body.lastIndexOf("]");
  } else {
    start = objStart;
    end = body.lastIndexOf("}");
  }
  if (start < 0 || end <= start) throw new Error("no JSON in model output");
  return JSON.parse(body.slice(start, end + 1));
}

function extractJsonObject(text) {
  const value = extractJsonValue(text);
  if (value && typeof value === "object" && !Array.isArray(value)) return value;
  throw new Error("expected JSON object in model output");
}

/** Normalize rerank payload: {"picks":[...]} or bare [{id,reason}, ...]. */
function extractPicks(text) {
  const value = extractJsonValue(text);
  if (Array.isArray(value)) return value;
  if (value && Array.isArray(value.picks)) return value.picks;
  throw new Error("expected picks array in model output");
}

async function ollamaGenerate(prompt, { temperature = 0.1, numPredict = 512 } = {}) {
  const res = await fetch(`${OLLAMA_HOST}/api/generate`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model: OLLAMA_MODEL,
      prompt,
      stream: false,
      options: { temperature, num_predict: numPredict },
    }),
  });
  if (!res.ok) throw new Error(`ollama HTTP ${res.status}`);
  const data = await res.json();
  const out = (data?.response || "").trim();
  if (!out) throw new Error("empty ollama response");
  return out;
}

export async function parseRecommendIntent(query) {
  const prompt = `你是电影/剧集推荐系统的意图解析器。把用户话解析成结构化约束。只输出一个 JSON 对象（不要 markdown）：
{"kind":"movie|tv|any","places_include":[],"age_max":null或整数,"age_min":null或整数,"family_friendly":true或false,"genres_include":[],"genres_exclude":[],"forms_include":[],"moods":[],"quality":"high|any","keywords":[],"exclude_genres_for_kids":true或false,"notes":"一句话复述需求"}

核心逻辑（必须遵守）：
- 用户提到的多个条件是「同时满足」(AND)，缺一不可。例如「国产悬疑剧」= kind=tv AND places 含中国大陆 AND genres 含悬疑；不能只保留地区丢掉类型，也不能只保留类型丢掉地区。
- 片库匹配是下一步的事：你只负责把约束写全、写对；不要因为担心库里没有就省略某一约束。

字段：
- kind：明确电影/片子/影片→movie；剧/剧集/网剧/连续剧，或「X剧」（韩剧/日剧/美剧/英剧/港剧/台剧/国剧/悬疑剧等）→tv；否则 any
- places_include：产地，只用这些标准名：中国大陆/中国香港/中国台湾/华语/韩国/日本/美国/英国。口语映射：国产/大陆/内地/国剧→中国大陆；港剧→中国香港；台剧→中国台湾；韩剧→韩国；日剧→日本；美剧→美国；英剧→英国。无地区要求→[]
- family_friendly / age_*：仅当明确提到孩子、小朋友、青少年、合家欢、亲子、适合N岁、全家带小孩 时才为 true / 填年龄。安静、下雨天、催泪、像某部电影、找某导演 → family_friendly=false，age 为 null
- genres_include / genres_exclude：中文库名 剧情/喜剧/爱情/犯罪/惊悚/历史/战争/悬疑/冒险/奇幻/动作/纪录/音乐/恐怖/科幻/家庭/西部/动画/儿童。用户说的类型都放进 include；不确定就 []，勿乱加「家庭」「动画」。用户说不要动画→动画进 exclude
- forms_include：仅当用户明确要动画/纪录片/迷你剧等形态时填写
- quality：优秀/经典/佳片/最好→high，否则 any
- keywords：导演名、作品名、主题词；不要把已写入 places/genres/kind 的词再塞进来；去掉口语虚词

用户：${query}`;

  const raw = await ollamaGenerate(prompt, { temperature: 0.05, numPredict: 400 });
  const parsed = extractJsonObject(raw);
  let genresInclude = [...new Set((parsed.genres_include ?? []).map(normalizeGenre).filter(Boolean))];
  let genresExclude = [...new Set((parsed.genres_exclude ?? []).map(normalizeGenre).filter(Boolean))];
  let placesInclude = [...new Set((parsed.places_include ?? []).map(normalizePlace).filter(Boolean))];
  let ageMax = parsed.age_max == null || parsed.age_max === "" ? null : Number(parsed.age_max);
  let ageMin = parsed.age_min == null || parsed.age_min === "" ? null : Number(parsed.age_min);
  const KNOWN_FORMS = new Set(["动画", "纪录片", "电影", "剧集", "迷你剧", "电视电影"]);
  let formsInclude = [
    ...new Set(
      (parsed.forms_include ?? [])
        .map((x) => String(x).trim())
        .filter((x) => KNOWN_FORMS.has(x)),
    ),
  ];
  let kind = parsed.kind === "movie" || parsed.kind === "tv" ? parsed.kind : "any";

  // Soft guardrails only when the model clearly over-tags kids / animation defaults.
  // Constraint composition (region ∩ genre ∩ kind) comes from the LLM, not regex cues.
  const kidCue =
    /(\d+\s*[-~～到至]?\s*\d*\s*岁)|孩子|儿童|小朋友|青少年|亲子|合家欢|带小孩|kids?\b|children\b|teens?\b/i.test(
      query,
    );
  const familyAllCue = /全家|合家欢|亲子/.test(query);
  const family = kidCue || (familyAllCue && Boolean(parsed.family_friendly));
  if (!family) {
    ageMax = null;
    ageMin = null;
    genresExclude = genresExclude.filter((g) => !KID_EXCLUDE_GENRES.includes(g));
  } else if (!Number.isFinite(ageMax)) {
    const m = query.match(/(\d{1,2})\s*岁/);
    if (m) ageMax = Number(m[1]);
    const range = query.match(/(\d{1,2})\s*[,，、]\s*(\d{1,2})\s*岁/);
    if (range) ageMax = Math.max(Number(range[1]), Number(range[2]));
  }

  const noAnim = genresExclude.includes("动画") || /不要动画|别(?:要)?动画|非动画|不要卡通|no\s*animation|live[\s-]?action/i.test(query);
  const wantAnim = !noAnim && (genresInclude.includes("动画") || formsInclude.includes("动画"));

  if (family && parsed.exclude_genres_for_kids !== false) {
    for (const g of KID_EXCLUDE_GENRES) {
      if (genresInclude.includes(g)) continue;
      if (!genresExclude.includes(g)) genresExclude.push(g);
    }
  }

  // TV asks should not default into an animation pool.
  if (kind === "tv" && !wantAnim) {
    genresInclude = genresInclude.filter((g) => g !== "动画");
    formsInclude = formsInclude.filter((f) => f !== "动画");
    if (!genresExclude.includes("动画")) genresExclude.push("动画");
  }

  if (noAnim) {
    if (!genresExclude.includes("动画")) genresExclude.push("动画");
    formsInclude = formsInclude.filter((f) => f !== "动画");
    genresInclude = genresInclude.filter((g) => g !== "动画");
  } else if (wantAnim) {
    if (!genresInclude.includes("动画")) genresInclude.push("动画");
    if (!formsInclude.includes("动画")) formsInclude.push("动画");
    genresExclude = genresExclude.filter((g) => g !== "动画");
  } else if (family && !genresInclude.length && kind !== "tv") {
    genresInclude.push("动画", "家庭", "冒险", "奇幻", "喜剧");
  }

  if (!wantAnim) formsInclude = formsInclude.filter((f) => f !== "动画");
  if (!formsInclude.includes("纪录片") && !genresInclude.includes("纪录")) {
    formsInclude = formsInclude.filter((f) => f !== "纪录片");
  }

  const PLACE_AS_KW = new Set(Object.keys(PLACE_ALIASES).concat(Object.keys(PLACE_MATCHERS)));
  const STOP_KEYWORDS = new Set([
    "优秀", "经典", "佳片", "最好", "推荐", "电影", "片子", "一部", "一些", "适合", "好看",
    "电视剧", "剧集", "小朋友", "孩子", "悬疑", "科幻", "动作", "喜剧", "爱情",
    "best", "great", "movie", "movies", "film", "films", "tv", "show", "shows",
    ...PLACE_AS_KW,
  ]);
  let keywords = [
    ...new Set(
      [...(parsed.keywords ?? []).map((x) => String(x).trim()).filter(Boolean), ...seedKeywordsFromQuery(query)].filter(
        (k) => k && !STOP_KEYWORDS.has(k.toLowerCase()) && !STOP_KEYWORDS.has(k) && k.length >= 2,
      ),
    ),
  ];
  // If model stuffed region into keywords instead of places_include, lift it once.
  const lifted = [];
  keywords = keywords.filter((k) => {
    const p = normalizePlace(k);
    if (p && PLACE_MATCHERS[p]) {
      lifted.push(p);
      return false;
    }
    return true;
  });
  for (const p of lifted) {
    if (!placesInclude.includes(p)) placesInclude.push(p);
  }

  return {
    kind,
    ageMax: Number.isFinite(ageMax) ? ageMax : null,
    ageMin: Number.isFinite(ageMin) ? ageMin : null,
    familyFriendly: family,
    placesInclude,
    genresInclude,
    genresExclude,
    formsInclude,
    moods: [...new Set((parsed.moods ?? []).map((x) => String(x).trim()).filter(Boolean))],
    quality: parsed.quality === "any" ? "any" : "high",
    keywords,
    notes: String(parsed.notes ?? "").trim(),
    rawModel: raw,
  };
}

/** Deterministic cues small models drop (director name, 《title》). */
function seedKeywordsFromQuery(query) {
  const out = [];
  for (const m of String(query).matchAll(/《([^》]+)》/g)) out.push(m[1]);
  for (const m of String(query).matchAll(/"([^"]+)"/g)) out.push(m[1]);
  const dir = String(query).match(/([\u4e00-\u9fffA-Za-z·\s]{2,12})(?:导演|執導|执导)/);
  if (dir) out.push(dir[1].trim());
  return out;
}

function workIdFromSearchHit(hit) {
  if (hit.type !== "movie" && hit.type !== "tv") return null;
  const m = String(hit.href ?? "").match(/\/(?:movies|tv)\/([^/]+)/);
  return m?.[1] ?? null;
}

function fetchWorkRowsByIds(db, ids) {
  if (!ids.length) return [];
  const placeholders = ids.map(() => "?").join(",");
  return db
    .prepare(
      `SELECT w.id, w.kind, w.zh, w.en, w.year_start, w.form, w.poster, w.runtime, w.place,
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
       WHERE w.id IN (${placeholders})`,
    )
    .all(...ids);
}

function loadCandidateRows(db, intent, limit = 80) {
  const where = [];
  const params = [];

  if (intent.kind === "movie" || intent.kind === "tv") {
    where.push("w.kind = ?");
    params.push(intent.kind);
  }

  // Only hard-filter form for explicit kid/animation asks.
  if (intent.familyFriendly && intent.formsInclude.includes("动画")) {
    where.push(`(w.form = '动画' OR EXISTS (
      SELECT 1 FROM work_genres g WHERE g.work_id = w.id AND g.name_zh IN ('动画','家庭','儿童')
    ))`);
  } else if (intent.formsInclude.length && !intent.formsInclude.every((f) => f === "动画")) {
    where.push(`w.form IN (${intent.formsInclude.map(() => "?").join(",")})`);
    params.push(...intent.formsInclude);
  }

  const sql = `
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
    ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
    ORDER BY list_count DESC, (douban IS NULL), douban DESC
    LIMIT 500
  `;

  let rows = db.prepare(sql).all(...params);
  const keywordHitIds = new Set();

  const excludeAnim = intent.genresExclude.includes("动画");
  const wantsLiveGenre = intent.genresInclude.some((g) =>
    ["悬疑", "科幻", "动作", "惊悚", "犯罪"].includes(g),
  );
  // Kid + animation *movie* pool only — never for TV asks (would wipe 韩剧 etc.).
  const preferAnimPool =
    intent.familyFriendly &&
    intent.kind !== "tv" &&
    !excludeAnim &&
    !wantsLiveGenre &&
    (intent.formsInclude.includes("动画") ||
      intent.genresInclude.includes("动画") ||
      !intent.genresInclude.length);
  if (preferAnimPool) {
    const kidSql = `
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
      WHERE w.kind = 'movie'
        AND (
          w.form = '动画'
          OR EXISTS (
            SELECT 1 FROM work_genres g
            WHERE g.work_id = w.id AND g.name_zh IN ('动画','家庭','儿童')
          )
        )
      ORDER BY list_count DESC, (douban IS NULL), douban DESC
      LIMIT 200`;
    const kidRows = db.prepare(kidSql).all();
    if (kidRows.length >= 5) rows = kidRows;
  }

  // Keyword / title / director: prefer FTS hits as the primary pool when present.
  if (intent.keywords.length) {
    const hitIds = [];
    for (const kw of intent.keywords) {
      for (const h of searchCatalog(db, kw, 30)) {
        const id = workIdFromSearchHit(h);
        if (!id || keywordHitIds.has(id)) continue;
        keywordHitIds.add(id);
        hitIds.push(id);
      }
    }
    if (hitIds.length) {
      const found = fetchWorkRowsByIds(db, hitIds);
      const byId = new Map(found.map((r) => [r.id, r]));
      let preferred = hitIds.map((id) => byId.get(id)).filter(Boolean);
      if (intent.kind === "movie" || intent.kind === "tv") {
        const pref = preferred.filter((r) => r.kind === intent.kind);
        if (pref.length) preferred = pref;
      }
      // Director/title cues: stay inside FTS hits; don't drown them in list-count leaders.
      rows = preferred.length >= 3 ? preferred : [...preferred, ...rows.filter((r) => !keywordHitIds.has(r.id))];
    }
  }

  // Execute LLM places as hard filter (AND with everything else). No query-regex region cues.
  const places = intent.placesInclude ?? [];
  let regionLocked = false;
  if (places.length) {
    const matchers = places.map((p) => PLACE_MATCHERS[p]).filter(Boolean);
    if (matchers.length) {
      rows = rows.filter((r) => matchers.some((re) => re.test(String(r.place ?? ""))));
      regionLocked = true;
    }
  }

  /** @type {string|null} */
  let emptyReason = null;

  if (intent.genresInclude.length) {
    const need = new Set(intent.genresInclude);
    const filtered = rows.filter((r) => {
      const gs = new Set(String(r.genres ?? "").split("·").filter(Boolean));
      for (const g of need) if (gs.has(g)) return true;
      return false;
    });
    // Intent constraints are AND: never drop genre to fill the list.
    if (filtered.length) {
      rows = filtered;
    } else {
      const genreLabel = intent.genresInclude.slice(0, 4).join("/");
      const placeLabel = places.length ? places.slice(0, 3).join("/") : "";
      emptyReason = placeLabel
        ? `没有同时满足「${placeLabel}」与类型「${genreLabel}」的作品`
        : `没有类型含「${genreLabel}」的作品`;
      rows = [];
    }
  } else if (intent.familyFriendly && preferAnimPool && !wantsLiveGenre) {
    const isAnimFamily = (r) => {
      const gs = String(r.genres ?? "").split("·").filter(Boolean);
      return r.form === "动画" || gs.includes("动画") || gs.includes("家庭") || gs.includes("儿童");
    };
    const isSoftKid = (r) => {
      const gs = String(r.genres ?? "").split("·").filter(Boolean);
      return isAnimFamily(r) || gs.includes("奇幻") || gs.includes("喜剧") || (gs.includes("冒险") && !gs.includes("战争"));
    };
    const strict = rows.filter(isAnimFamily);
    const soft = rows.filter(isSoftKid);
    if ((intent.ageMax ?? 99) <= 13 && strict.length >= 5) rows = strict;
    else if (soft.length >= 5) rows = soft;
  }

  if (intent.genresExclude.length) {
    const bad = new Set(intent.genresExclude);
    rows = rows.filter((r) => {
      const gs = String(r.genres ?? "").split("·").filter(Boolean);
      // Hard drop animation when excluded (form or genre).
      if (bad.has("动画") && (r.form === "动画" || gs.includes("动画"))) return false;
      const hits = gs.filter((g) => bad.has(g));
      if (!hits.length) return true;
      // Soft kid exceptions: allow mild labels on true family animation only when anim not excluded.
      if (
        intent.familyFriendly &&
        !bad.has("动画") &&
        (r.form === "动画" || gs.includes("家庭") || gs.includes("动画"))
      ) {
        if (hits.includes("恐怖")) return false;
        return !hits.includes("犯罪") && !hits.includes("战争");
      }
      return false;
    });
  }

  if (intent.quality === "high" && rows.length) {
    const rich = rows.filter((r) => (r.list_count ?? 0) >= 1 || (r.douban ?? 0) >= 7.5 || (r.imdb ?? 0) >= 7.5);
    // Don't quality-filter a locked regional pool down to empty.
    if (rich.length >= 3 || (regionLocked && rich.length >= 1)) rows = rich.length ? rich : rows;
  }

  if (regionLocked && !rows.length && !emptyReason) {
    emptyReason = "该地区在片库中暂无匹配作品";
  }

  const certByWork = loadCertifications(db, rows.map((r) => r.id));

  // Soft age ceiling for kids: keep unknowns; drop clearly-too-old when we have certs.
  // ageMax+2 keeps PG-13 for a 13yo ask; drops typical R / TV-MA (~17).
  if (intent.familyFriendly && intent.ageMax != null && rows.length) {
    const capped = rows.filter((r) => {
      const age = softMinAge(certByWork.get(r.id) ?? []);
      if (age == null) return true;
      return age <= intent.ageMax + 2;
    });
    if (capped.length >= 5) rows = capped;
    else if (!capped.length && rows.length) {
      emptyReason = emptyReason || `没有同时满足年龄（≤${intent.ageMax + 2}）与其它条件的作品`;
      rows = [];
    }
  }

  const ranked = rows
    .slice(0, limit)
    .map((r) => {
      const certs = certByWork.get(r.id) ?? [];
      const softAge = softMinAge(certs);
      let score = (r.list_count ?? 0) * 100;
      if (r.douban) score += r.douban * 8;
      if (r.imdb) score += r.imdb * 6;
      const gs = String(r.genres ?? "").split("·").filter(Boolean);
      // Prefer titles that hit more of the requested genres.
      let genreHits = 0;
      for (const g of intent.genresInclude) if (gs.includes(g)) genreHits += 1;
      if (genreHits) score += 40 * genreHits + (genreHits > 1 ? 30 : 0);
      if (keywordHitIds.has(r.id)) score += 5000;
      if (intent.familyFriendly) {
        if (!excludeAnim) {
          if (r.form === "动画" || gs.includes("动画")) score += 120;
          if (gs.includes("家庭") || gs.includes("儿童")) score += 90;
        } else if (r.form === "动画" || gs.includes("动画")) {
          score -= 200;
        }
        if (gs.includes("奇幻") || gs.includes("喜剧")) score += 35;
        if (gs.includes("冒险") && !gs.includes("战争") && !gs.includes("动作")) score += 25;
        if (gs.includes("战争") || gs.includes("犯罪")) score -= 80;
        if (
          !excludeAnim &&
          (r.list_count ?? 0) >= 3 &&
          !(r.form === "动画" || gs.includes("动画") || gs.includes("家庭"))
        ) {
          score -= 50;
        }
        score += parentalScoreDelta(intent.ageMax, softAge);
      }
      return { ...r, score, _certs: certs, _softAge: softAge };
    })
    .sort((a, b) => b.score - a.score);

  return { rows: ranked, emptyReason, regionLocked };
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
    // table may not exist yet on a stale read-only handle
  }
  return map;
}

/** Template reason from intent matches — no LLM. */
function heuristicReason(row, intent) {
  const bits = [];
  const gs = String(row.genres ?? "").split("·").filter(Boolean);
  const hitGenres = intent.genresInclude.filter((g) => gs.includes(g));
  if (hitGenres.length) bits.push(`类型含${hitGenres.slice(0, 3).join("/")}`);
  if ((intent.placesInclude ?? []).includes("中国大陆") && /中国大陆/.test(String(row.place ?? ""))) {
    bits.push("中国大陆");
  }
  if (intent.ageMax != null) {
    const age = row._softAge;
    if (age != null && age <= intent.ageMax) bits.push(`分级约适合≤${intent.ageMax}岁`);
    else if (age != null && age <= intent.ageMax + 2) bits.push(`分级接近≤${intent.ageMax}岁（软年龄约${age}）`);
    else bits.push(`面向≤${intent.ageMax}岁筛选`);
  }
  if (intent.genresExclude.includes("动画") && row.form !== "动画" && !gs.includes("动画")) {
    bits.push("非动画");
  }
  if (intent.keywords?.length) {
    const title = `${row.zh ?? ""} ${row.en ?? ""}`;
    const kwHit = intent.keywords.filter((k) => title.includes(k));
    if (kwHit.length) bits.push(`匹配「${kwHit[0]}」`);
  }
  if (row.douban != null) bits.push(`豆瓣 ${row.douban}`);
  else if ((row.list_count ?? 0) >= 2) bits.push(`出现在 ${row.list_count} 个片单`);
  if (!bits.length) bits.push("片单启发式排序");
  return bits.join(" · ");
}

function heuristicPick(intent, candidates, limit) {
  return candidates.slice(0, limit).map((c) => ({
    ...c,
    reason: heuristicReason(c, intent),
  }));
}

async function ollamaPick(query, intent, candidates, limit) {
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

function parentalMeta(intent, items) {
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

function safeJsonParse(s) {
  try {
    return JSON.parse(s);
  } catch {
    return [];
  }
}

function present(row) {
  return {
    id: row.id,
    kind: row.kind,
    titleZh: row.zh || row.en,
    titleEn: row.en,
    year: row.year_start,
    form: row.form,
    genres: row.genres ? String(row.genres).split("·").filter(Boolean) : [],
    listCount: row.list_count ?? 0,
    douban: row.douban ?? null,
    imdb: row.imdb ?? null,
    poster: row.poster ?? null,
    href: row.kind === "tv" ? `/tvs/${row.id}/` : `/movies/${row.id}/`,
    reason: row.reason || null,
    score: row.score ?? null,
    parental: presentParental(row),
  };
}

function intentPublic(intent) {
  return {
    kind: intent.kind,
    ageMax: intent.ageMax,
    ageMin: intent.ageMin,
    familyFriendly: intent.familyFriendly,
    placesInclude: intent.placesInclude ?? [],
    genresInclude: intent.genresInclude,
    genresExclude: intent.genresExclude,
    formsInclude: intent.formsInclude,
    moods: intent.moods,
    quality: intent.quality,
    keywords: intent.keywords,
    notes: intent.notes,
  };
}

/** Short bilingual-friendly summary for SSE / UI logs. */
export function summarizeIntent(intent) {
  const parts = [];
  if (intent.kind === "movie") parts.push("电影");
  else if (intent.kind === "tv") parts.push("剧集");
  else parts.push("影视");
  if (intent.placesInclude?.length) parts.push(intent.placesInclude.slice(0, 3).join("/"));
  if (intent.ageMax != null) {
    const lo = intent.ageMin != null ? `${intent.ageMin}–${intent.ageMax}` : `≤${intent.ageMax}`;
    parts.push(`适合${lo}岁`);
  }
  if (intent.familyFriendly) parts.push("家庭向");
  if (intent.genresInclude?.length) parts.push(`类型含${intent.genresInclude.slice(0, 4).join("/")}`);
  if (intent.keywords?.length) parts.push(`关键词 ${intent.keywords.slice(0, 3).join("、")}`);
  if (intent.moods?.length) parts.push(intent.moods.slice(0, 2).join("、"));
  return parts.join(" · ") || "通用推荐";
}

/** Short-lived intent cache so「换一批」skips another LLM parse. */
const INTENT_CACHE_TTL_MS = 15 * 60 * 1000;
/** @type {Map<string, { at: number, intent: Awaited<ReturnType<typeof parseRecommendIntent>> }>} */
const intentCache = new Map();

async function intentForQuery(query) {
  const hit = intentCache.get(query);
  if (hit && Date.now() - hit.at < INTENT_CACHE_TTL_MS) return { intent: hit.intent, cached: true };
  const intent = await parseRecommendIntent(query);
  intentCache.set(query, { at: Date.now(), intent });
  if (intentCache.size > 200) {
    const oldest = [...intentCache.entries()].sort((a, b) => a[1].at - b[1].at)[0];
    if (oldest) intentCache.delete(oldest[0]);
  }
  return { intent, cached: false };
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
 * Default: rule/FTS ranking + template reasons. Pass rerank=true for optional LLM pick.
 * offset / excludeIds:「换一批」— same ranked list, next page or skip seen ids.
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

  const { intent, cached } = await intentForQuery(query);
  const intentOut = intentPublic(intent);
  onStage?.("intent", {
    message: cached
      ? `沿用理解：${summarizeIntent(intentOut)}`
      : `理解为：${summarizeIntent(intentOut)}`,
    intent: intentOut,
    cached,
  });

  const loaded = loadCandidateRows(db, intent, 80);
  let candidates = loaded.rows;
  const emptyReason = loaded.emptyReason;
  if (excludeIds.size) {
    candidates = candidates.filter((c) => !excludeIds.has(c.id));
  }
  const rankedTotal = candidates.length;

  if (offset >= rankedTotal && rankedTotal > 0) {
    offset = 0;
    wrapped = true;
  }
  const window = candidates.slice(offset);
  onStage?.("candidates", {
    message: emptyReason
      ? emptyReason
      : refreshing
        ? `候选 ${rankedTotal} 部 · 从第 ${offset + 1} 部起`
        : `从片单里筛出 ${rankedTotal} 部候选`,
    count: rankedTotal,
    offset,
    emptyReason,
  });

  let picked;
  let modelPickCount = 0;
  let paddedCount = 0;

  if (rerank) {
    onStage?.("rerank", { message: "本地模型精排中…" });
    picked = await ollamaPick(query, intent, window, limit);
    modelPickCount = picked.length;
    const chosen = new Set(picked.map((p) => p.id));
    const merged = [...picked];
    for (const c of window) {
      if (merged.length >= limit) break;
      if (chosen.has(c.id)) continue;
      chosen.add(c.id);
      merged.push({
        ...c,
        reason: modelPickCount > 0 ? "片单启发式补齐" : heuristicReason(c, intent),
      });
    }
    paddedCount = Math.max(0, merged.length - modelPickCount);
    picked = merged;
  } else {
    onStage?.("rerank", { message: "按类型、分级与片单分数排序…" });
    picked = heuristicPick(intent, window, limit);
    modelPickCount = picked.length;
  }

  const items = picked.map(present);
  const consumed = offset + items.length;
  const hasMore = consumed < rankedTotal;
  // When exhausted, next click sends offset=rankedTotal → wraps to 0.
  const nextOffset = hasMore ? consumed : rankedTotal;

  const result = {
    query,
    intent: intentOut,
    parentalGuidance: parentalMeta(intent, items),
    items,
    emptyReason: items.length ? null : emptyReason,
    meta: {
      model: OLLAMA_MODEL,
      candidateCount: rankedTotal,
      elapsedMs: Date.now() - started,
      rerank,
      rankMode: rerank ? "llm" : "heuristic",
      modelPickCount,
      paddedCount,
      offset,
      requestedOffset,
      nextOffset,
      hasMore,
      wrapped,
      intentCached: cached,
      regionLocked: loaded.regionLocked,
      emptyReason: items.length ? null : emptyReason,
    },
  };

  let doneMsg = `选出 ${items.length} 部`;
  if (!items.length && emptyReason) {
    doneMsg = emptyReason;
  } else if (rerank && paddedCount > 0 && modelPickCount > 0) {
    doneMsg = `选出 ${items.length} 部（模型精选 ${modelPickCount} · 补齐 ${paddedCount}）`;
  } else if (!rerank) {
    doneMsg = wrapped
      ? `选出 ${items.length} 部（已看完，从头再来）`
      : `选出 ${items.length} 部（规则排序${offset ? ` · 第 ${offset + 1}–${offset + items.length} 部` : ""}）`;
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
