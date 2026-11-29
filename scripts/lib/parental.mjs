/**
 * Parental / age certification helpers.
 * Letter grades are often conservative — store multi-country rows + meanings as 详情,
 * and use age_approx only for soft ranking (not hard bans).
 */

export const CERT_COUNTRY_PRIORITY = ["US", "GB", "HK", "TW", "CN", "JP", "DE", "FR", "AU", "CA", "KR", "BR"];

/** @type {Record<string, Record<string, { zh: string, en: string, age: number }>>} */
const MEANINGS = {
  US: {
    G: { zh: "各级皆可", en: "General Audiences", age: 0 },
    PG: { zh: "建议家长指导", en: "Parental Guidance Suggested", age: 8 },
    "PG-13": { zh: "13 岁以下建议家长陪同", en: "Parents Strongly Cautioned", age: 13 },
    R: { zh: "17 岁以下须家长陪同", en: "Restricted", age: 17 },
    "NC-17": { zh: "17 岁以下禁止", en: "Adults Only", age: 18 },
    "TV-Y": { zh: "全年龄儿童", en: "All Children", age: 0 },
    "TV-Y7": { zh: "7 岁及以上", en: "Directed to Older Children", age: 7 },
    "TV-G": { zh: "各级皆可", en: "General Audience", age: 0 },
    "TV-PG": { zh: "建议家长指导", en: "Parental Guidance Suggested", age: 8 },
    "TV-14": { zh: "14 岁以下建议家长陪同", en: "Parents Strongly Cautioned", age: 14 },
    "TV-MA": { zh: "仅适合成人", en: "Mature Audience", age: 17 },
  },
  GB: {
    U: { zh: "普遍级", en: "Universal", age: 0 },
    PG: { zh: "家长指导", en: "Parental Guidance", age: 8 },
    "12": { zh: "12 岁及以上", en: "Suitable for 12+", age: 12 },
    "12A": { zh: "12 岁及以上（影院可陪同）", en: "Cinema 12A", age: 12 },
    "15": { zh: "15 岁及以上", en: "Suitable for 15+", age: 15 },
    "18": { zh: "18 岁及以上", en: "Suitable for adults", age: 18 },
  },
  HK: {
    I: { zh: "第 I 级：适合任何年龄", en: "I — Suitable for all ages", age: 0 },
    IIA: { zh: "第 IIA 级：儿童不宜", en: "IIA — Not suitable for children", age: 12 },
    IIB: { zh: "第 IIB 级：青少年及儿童不宜", en: "IIB — Not suitable for young persons and children", age: 15 },
    III: { zh: "第 III 级：只准 18 岁或以上", en: "III — Persons aged 18+ only", age: 18 },
  },
  TW: {
    "0+": { zh: "普遍级", en: "General", age: 0 },
    "普遍級": { zh: "普遍级", en: "General", age: 0 },
    "普遍级": { zh: "普遍级", en: "General", age: 0 },
    G: { zh: "普遍级", en: "General", age: 0 },
    "保護級": { zh: "保护级（未满 6 岁不宜）", en: "Protected", age: 6 },
    "保护级": { zh: "保护级（未满 6 岁不宜）", en: "Protected", age: 6 },
    P: { zh: "保护级", en: "Protected", age: 6 },
    "輔12級": { zh: "辅导 12 岁级", en: "Parental guidance 12+", age: 12 },
    "辅12级": { zh: "辅导 12 岁级", en: "Parental guidance 12+", age: 12 },
    "輔15級": { zh: "辅导 15 岁级", en: "Parental guidance 15+", age: 15 },
    "辅15级": { zh: "辅导 15 岁级", en: "Parental guidance 15+", age: 15 },
    "限制級": { zh: "限制级（18+）", en: "Restricted 18+", age: 18 },
    "限制级": { zh: "限制级（18+）", en: "Restricted 18+", age: 18 },
  },
  CN: {
    "适合所有年龄": { zh: "适合所有年龄", en: "All ages", age: 0 },
  },
  JP: {
    G: { zh: "G：全年龄", en: "G — All ages", age: 0 },
    PG12: { zh: "PG12：12 岁未満家长指导", en: "PG12", age: 12 },
    "PG-12": { zh: "PG12：12 岁未満家长指导", en: "PG12", age: 12 },
    R15: { zh: "R15+：15 岁未満禁止", en: "R15+", age: 15 },
    "R15+": { zh: "R15+：15 岁未満禁止", en: "R15+", age: 15 },
    R18: { zh: "R18+：18 岁未満禁止", en: "R18+", age: 18 },
    "R18+": { zh: "R18+：18 岁未満禁止", en: "R18+", age: 18 },
  },
  DE: {
    "0": { zh: "FSK 0", en: "FSK 0", age: 0 },
    "6": { zh: "FSK 6", en: "FSK 6", age: 6 },
    "12": { zh: "FSK 12", en: "FSK 12", age: 12 },
    "16": { zh: "FSK 16", en: "FSK 16", age: 16 },
    "18": { zh: "FSK 18", en: "FSK 18", age: 18 },
  },
  FR: {
    TP: { zh: "所有观众", en: "Tous publics", age: 0 },
    "U": { zh: "所有观众", en: "Tous publics", age: 0 },
    "10": { zh: "10 岁以下不宜", en: "Not under 10", age: 10 },
    "12": { zh: "12 岁以下不宜", en: "Not under 12", age: 12 },
    "16": { zh: "16 岁以下不宜", en: "Not under 16", age: 16 },
    "18": { zh: "18 岁以下禁止", en: "Not under 18", age: 18 },
  },
  AU: {
    G: { zh: "G", en: "General", age: 0 },
    PG: { zh: "PG", en: "Parental Guidance", age: 8 },
    M: { zh: "M：建议 15+", en: "Mature", age: 15 },
    MA15: { zh: "MA15+", en: "Mature Accompanied 15+", age: 15 },
    "MA15+": { zh: "MA15+", en: "Mature Accompanied 15+", age: 15 },
    R18: { zh: "R18+", en: "Restricted 18+", age: 18 },
    "R18+": { zh: "R18+", en: "Restricted 18+", age: 18 },
  },
  CA: {
    G: { zh: "G", en: "General", age: 0 },
    PG: { zh: "PG", en: "Parental Guidance", age: 8 },
    "14A": { zh: "14A", en: "14A", age: 14 },
    "18A": { zh: "18A", en: "18A", age: 18 },
    R: { zh: "R", en: "Restricted", age: 17 },
  },
  KR: {
    ALL: { zh: "全年龄", en: "All", age: 0 },
    "All": { zh: "全年龄", en: "All", age: 0 },
    "12": { zh: "12+", en: "12+", age: 12 },
    "15": { zh: "15+", en: "15+", age: 15 },
    "18": { zh: "18+", en: "18+", age: 18 },
    "19": { zh: "19+", en: "19+", age: 19 },
  },
};

export function normalizeCertLabel(raw) {
  return String(raw ?? "")
    .trim()
    .replace(/\s+/g, " ");
}

export function explainCertification(country, certification) {
  const c = String(country ?? "").toUpperCase();
  const label = normalizeCertLabel(certification);
  if (!label) return null;
  const table = MEANINGS[c] ?? {};
  const hit =
    table[label] ||
    table[label.toUpperCase()] ||
    table[label.replace(/\s+/g, "")] ||
    null;
  if (hit) return { ...hit, certification: label, country: c };

  // Numeric-only fallbacks (DE/FR/KR style)
  const num = label.match(/^(\d+)\+?$/);
  if (num) {
    const age = Number(num[1]);
    return {
      zh: `${c} ${label}`,
      en: `${c} ${label}`,
      age,
      certification: label,
      country: c,
    };
  }
  return { zh: `${c} ${label}`, en: `${c} ${label}`, age: null, certification: label, country: c };
}

/** Prefer theatrical (type 3), else any non-empty certification for a country. */
export function pickMovieCertForCountry(releaseDates) {
  const withCert = (releaseDates ?? []).filter((r) => normalizeCertLabel(r.certification));
  if (!withCert.length) return null;
  const theatrical = withCert.filter((r) => r.type === 3);
  const pool = theatrical.length ? theatrical : withCert;
  pool.sort((a, b) => String(b.release_date ?? "").localeCompare(String(a.release_date ?? "")));
  return pool[0];
}

export function certificationsFromTmdbMovie(releaseDatesPayload) {
  const out = [];
  for (const block of releaseDatesPayload?.results ?? []) {
    const country = block.iso_3166_1;
    const picked = pickMovieCertForCountry(block.release_dates);
    if (!picked) continue;
    const explained = explainCertification(country, picked.certification);
    if (!explained) continue;
    out.push({
      country: explained.country,
      certification: explained.certification,
      meaning_zh: explained.zh,
      meaning_en: explained.en,
      age_approx: explained.age,
      descriptors: null,
      note: picked.note || null,
      release_type: picked.type ?? null,
    });
  }
  return out;
}

export function certificationsFromTmdbTv(contentRatingsPayload) {
  const out = [];
  for (const block of contentRatingsPayload?.results ?? []) {
    const explained = explainCertification(block.iso_3166_1, block.rating);
    if (!explained) continue;
    const descriptors = Array.isArray(block.descriptors) && block.descriptors.length
      ? JSON.stringify(block.descriptors)
      : null;
    out.push({
      country: explained.country,
      certification: explained.certification,
      meaning_zh: explained.zh,
      meaning_en: explained.en,
      age_approx: explained.age,
      descriptors,
      note: null,
      release_type: null,
    });
  }
  return out;
}

export function sortCertsForDisplay(rows) {
  const rank = new Map(CERT_COUNTRY_PRIORITY.map((c, i) => [c, i]));
  return [...rows].sort(
    (a, b) => (rank.get(a.country) ?? 99) - (rank.get(b.country) ?? 99) || a.country.localeCompare(b.country),
  );
}

/**
 * Soft age signal for ranking: first priority country with a numeric age
 * (US → GB → HK → …). Display still shows all countries as 详情.
 */
export function softMinAge(rows) {
  const byCountry = new Map();
  for (const r of rows) {
    if (r.age_approx == null) continue;
    if (!byCountry.has(r.country)) byCountry.set(r.country, r.age_approx);
  }
  for (const c of CERT_COUNTRY_PRIORITY) {
    if (byCountry.has(c)) return byCountry.get(c);
  }
  const vals = [...byCountry.values()];
  return vals.length ? Math.min(...vals) : null;
}

/**
 * Soft score delta for kid queries. Never a hard ban — PG-13 for a 13yo can stay.
 * @param {number|null} ageMax user intent
 * @param {number|null} softAge from certs
 */
export function parentalScoreDelta(ageMax, softAge) {
  if (ageMax == null || softAge == null) return 0;
  if (softAge <= ageMax) return 40;
  if (softAge <= ageMax + 2) return 10; // borderline (e.g. PG-13 for 12)
  if (softAge <= ageMax + 5) return -40;
  return -120;
}
