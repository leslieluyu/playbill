/** Genre / place vocabulary + whitelist validation for self-query. */

export const CANONICAL_GENRES = [
  "剧情",
  "喜剧",
  "爱情",
  "犯罪",
  "惊悚",
  "历史",
  "战争",
  "悬疑",
  "冒险",
  "奇幻",
  "动作",
  "纪录",
  "音乐",
  "恐怖",
  "科幻",
  "家庭",
  "西部",
  "动画",
  "儿童",
];

export const GENRE_ALIASES = {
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
  // Compound user terms → canonical via expandGenreToken
  警匪: "警匪",
  刑侦: "刑侦",
  罪案: "罪案",
  黑帮: "黑帮",
  黑道: "黑帮",
};

/** Expand compound genre terms to catalog genres. */
export const GENRE_COMPOUND_EXPANSIONS = {
  警匪: ["犯罪", "动作"],
  刑侦: ["犯罪", "悬疑"],
  罪案: ["犯罪", "悬疑"],
  黑帮: ["犯罪"],
};

export const PLACE_ALIASES = {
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

export const PLACE_MATCHERS = {
  中国大陆: /中国大陆|Mainland/i,
  中国香港: /中国香港|Hong Kong/i,
  中国台湾: /中国台湾|Taiwan/i,
  华语: /中国大陆|中国香港|中国台湾|China|Taiwan|Hong Kong/i,
  韩国: /韩国|Korea|South Korea/i,
  日本: /日本|Japan/i,
  美国: /美国|USA|United States|U\.S\./i,
  英国: /英国|UK|United Kingdom|Britain/i,
};

export const CANONICAL_PLACES = Object.keys(PLACE_MATCHERS);

export const KID_EXCLUDE_GENRES = ["恐怖", "犯罪", "惊悚", "战争"];

export const REGION_CUE_RE =
  /国产|大陆|内地|国剧|华语|中国|港剧|香港|台剧|台湾|韩剧|韩国|日剧|日本|美剧|美国|英剧|英国|Korea|Japan|USA|Britain|UK/i;

const CANONICAL_GENRE_SET = new Set(CANONICAL_GENRES);
const CANONICAL_PLACE_SET = new Set(CANONICAL_PLACES);

export function normalizeGenre(g) {
  const raw = String(g ?? "").trim();
  if (!raw) return null;
  return GENRE_ALIASES[raw.toLowerCase()] ?? GENRE_ALIASES[raw] ?? null;
}

export function expandGenreToken(g) {
  const normalized = normalizeGenre(g) ?? String(g ?? "").trim();
  if (!normalized) return [];
  if (GENRE_COMPOUND_EXPANSIONS[normalized]) return [...GENRE_COMPOUND_EXPANSIONS[normalized]];
  if (CANONICAL_GENRE_SET.has(normalized)) return [normalized];
  return [];
}

/** Map + expand + whitelist; drops unknown tokens. */
export function canonicalizeGenres(values) {
  const out = [];
  for (const v of values ?? []) {
    for (const g of expandGenreToken(v)) {
      if (CANONICAL_GENRE_SET.has(g) && !out.includes(g)) out.push(g);
    }
  }
  return out;
}

export function normalizePlace(p) {
  const raw = String(p ?? "").trim();
  if (!raw) return null;
  const n = PLACE_ALIASES[raw.toLowerCase()] ?? PLACE_ALIASES[raw] ?? null;
  return n && CANONICAL_PLACE_SET.has(n) ? n : null;
}

export function canonicalizePlaces(values) {
  const out = [];
  for (const v of values ?? []) {
    const p = normalizePlace(v);
    if (p && !out.includes(p)) out.push(p);
  }
  return out;
}

export function normalizeOp(op, fallback = "all") {
  return op === "any" ? "any" : fallback;
}

export function detectGenresFromQuery(query) {
  const q = String(query ?? "");
  const map = [
    { re: /警匪/, values: ["犯罪", "动作"] },
    { re: /刑侦|罪案/, values: ["犯罪", "悬疑"] },
    { re: /黑帮|黑道/, values: ["犯罪"] },
    { re: /剧情/, values: ["剧情"] },
    { re: /喜剧/, values: ["喜剧"] },
    { re: /爱情|恋爱/, values: ["爱情"] },
    { re: /犯罪/, values: ["犯罪"] },
    { re: /惊悚/, values: ["惊悚"] },
    { re: /历史/, values: ["历史"] },
    { re: /战争/, values: ["战争"] },
    { re: /悬疑/, values: ["悬疑"] },
    { re: /冒险/, values: ["冒险"] },
    { re: /奇幻/, values: ["奇幻"] },
    { re: /动作/, values: ["动作"] },
    { re: /纪录|纪录片/, values: ["纪录"] },
    { re: /音乐/, values: ["音乐"] },
    { re: /恐怖/, values: ["恐怖"] },
    { re: /科幻|sci-?fi|science fiction/i, values: ["科幻"] },
    { re: /家庭/, values: ["家庭"] },
    { re: /西部/, values: ["西部"] },
    { re: /动画|卡通/, values: ["动画"] },
    { re: /儿童/, values: ["儿童"] },
  ];
  const out = [];
  for (const item of map) {
    if (!item.re.test(q)) continue;
    for (const g of item.values) if (!out.includes(g)) out.push(g);
  }
  return out;
}

export function detectPlacesFromQuery(query) {
  const q = String(query ?? "");
  const out = [];
  const cues = [
    [/国产|大陆|内地|国剧|(?<![港台])中国(?!香港|台湾)/, "中国大陆"],
    [/港剧|香港/, "中国香港"],
    [/台剧|台湾/, "中国台湾"],
    [/华语/, "华语"],
    [/韩剧|韩国|Korea/i, "韩国"],
    [/日剧|日本|Japan/i, "日本"],
    [/美剧|美国|USA|United States/i, "美国"],
    [/英剧|英国|Britain|\bUK\b/i, "英国"],
  ];
  for (const [re, place] of cues) {
    if (re.test(q) && !out.includes(place)) out.push(place);
  }
  return out;
}

export function hasExplicitAllCue(query) {
  return /(同时|都要|并且|而且|且|兼具|\ball\b)/i.test(String(query ?? ""));
}

export function hasExplicitAnyCue(query) {
  return /(更倾向|或者|或是|任一|其中一个|\bor\b)/i.test(String(query ?? ""));
}

export function isGenericGenrePhrase(text) {
  const t = String(text ?? "").trim();
  if (!t) return false;
  return /^(警匪|刑侦|罪案|黑帮|剧情|喜剧|爱情|犯罪|惊悚|历史|战争|悬疑|冒险|奇幻|动作|纪录|纪录片|音乐|恐怖|科幻|家庭|西部|动画|儿童)(片|电影|剧|题材)?$/u.test(
    t,
  );
}
