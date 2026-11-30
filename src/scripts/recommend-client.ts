export const CERT_PRIORITY = ["US", "GB", "HK", "TW", "CN", "JP", "DE", "FR", "AU", "CA", "KR", "BR"];

export const STAGE_PCT: Record<string, number> = {
  start: 12,
  intent: 35,
  candidates: 55,
  resolve: 45,
  rerank: 78,
  done: 100,
  error: 100,
};

export type Cert = {
  country: string;
  certification: string;
  meaningZh?: string | null;
  meaningEn?: string | null;
  ageApprox?: number | null;
};

export type ListChip = { id: string; title: string };

export type RecommendItem = {
  id: string;
  kind: string;
  titleZh: string;
  titleEn?: string | null;
  year?: number | null;
  douban?: number | null;
  imdb?: number | null;
  poster?: string | null;
  href: string;
  reason?: string | null;
  genres?: string[];
  lists?: ListChip[];
  listCount?: number;
  parental?: {
    softAgeApprox?: number | null;
    certifications?: Cert[];
  };
};

export type RecommendResult = {
  query?: string;
  intent?: Record<string, unknown>;
  parentalGuidance?: {
    note?: string;
    requestedAgeMax?: number | null;
    familyFriendly?: boolean;
    itemsWithCerts?: number;
  };
  items?: RecommendItem[];
  emptyReason?: string | null;
  meta?: {
    candidateCount?: number;
    modelPickCount?: number;
    paddedCount?: number;
    elapsedMs?: number;
    rerank?: boolean;
    rankMode?: string;
    offset?: number;
    nextOffset?: number;
    hasMore?: boolean;
    wrapped?: boolean;
    intentCached?: boolean;
    emptyReason?: string | null;
    hardLocks?: string[];
  };
  message?: string;
  count?: number;
  modelPickCount?: number;
  paddedCount?: number;
  error?: string;
  detail?: string;
};

export function isEn() {
  return document.documentElement.classList.contains("lang-en");
}

export function escapeHtml(s: string) {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function titleOf(it: RecommendItem) {
  return isEn() ? it.titleEn || it.titleZh : it.titleZh || it.titleEn || "—";
}

export function sortCerts(certs: Cert[]) {
  const rank = new Map(CERT_PRIORITY.map((c, i) => [c, i]));
  return [...certs].sort(
    (a, b) => (rank.get(a.country) ?? 99) - (rank.get(b.country) ?? 99) || a.country.localeCompare(b.country),
  );
}

/** sessionStorage key for homepage → /recommend/ handoff (no ?q= in the URL). */
export const RECOMMEND_Q_KEY = "playbill-recommend-q";

export function recommendUrl(_q?: string) {
  return `/recommend/`;
}

export function renderParentalHtml(it: RecommendItem, guidanceNote?: string) {
  const certs = sortCerts(it.parental?.certifications ?? []).filter((c) =>
    CERT_PRIORITY.includes(c.country),
  );
  if (!certs.length) return "";
  const soft = it.parental?.softAgeApprox;
  const softLabel =
    soft != null ? (isEn() ? `Soft age ≈ ${soft}` : `软年龄约 ${soft}`) : "";
  const rows = certs
    .slice(0, 8)
    .map((c) => {
      const meaning = isEn() ? c.meaningEn || c.meaningZh : c.meaningZh || c.meaningEn;
      return `<li><span class="home-recommend-cert-country">${escapeHtml(c.country)}</span>
        <span class="home-recommend-cert-letter">${escapeHtml(c.certification)}</span>
        <span class="home-recommend-cert-meaning">${escapeHtml(meaning || "")}</span></li>`;
    })
    .join("");
  const note = guidanceNote
    ? `<p class="home-recommend-cert-note">${escapeHtml(guidanceNote)}</p>`
    : "";
  return `<details class="home-recommend-parental">
    <summary><span class="zh">家长指导分级</span><span class="en">Parental guidance</span>${
      softLabel ? ` · ${escapeHtml(softLabel)}` : ""
    }</summary>
    <ul class="home-recommend-certs">${rows}</ul>
    ${note}
  </details>`;
}

function renderTagsHtml(it: RecommendItem) {
  const chips: string[] = [];
  for (const g of (it.genres ?? []).slice(0, 3)) {
    chips.push(
      `<span class="home-recommend-tag home-recommend-tag--genre">${escapeHtml(g)}</span>`,
    );
  }
  for (const list of (it.lists ?? []).slice(0, 3)) {
    chips.push(
      `<a class="home-recommend-tag" href="/${escapeHtml(list.id)}/">${escapeHtml(list.title)}</a>`,
    );
  }
  if (!chips.length) return "";
  return `<div class="home-recommend-tags">${chips.join("")}</div>`;
}

export type RenderResultsOpts = {
  favoriteIds?: Set<string>;
};

export function renderResultsHtml(data: RecommendResult, opts: RenderResultsOpts = {}) {
  const items = data.items ?? [];
  if (!items.length) {
    const why = data.emptyReason || data.meta?.emptyReason;
    if (why) {
      return `<p class="home-recommend-empty">${escapeHtml(why)}</p>`;
    }
    return `<p class="home-recommend-empty">${
      isEn() ? "No picks this time. Try another description." : "这次没有挑出片子，换个说法再试。"
    }</p>`;
  }
  const note = data.parentalGuidance?.note;
  const fav = opts.favoriteIds ?? new Set<string>();
  const rows = items
    .map((it) => {
      const ratings = [
        it.douban != null ? `豆瓣 ${it.douban}` : null,
        it.imdb != null ? `IMDb ${it.imdb}` : null,
      ]
        .filter(Boolean)
        .join(" · ");
      const year = it.year != null ? String(it.year) : "";
      const reason = it.reason
        ? `<p class="home-recommend-reason">${escapeHtml(it.reason)}</p>`
        : "";
      const poster = it.poster
        ? `<img class="home-recommend-poster" src="${escapeHtml(it.poster)}" alt="" loading="lazy" width="440" height="660" />`
        : `<span class="home-recommend-poster home-recommend-poster--empty" aria-hidden="true"></span>`;
      const pressed = fav.has(it.id);
      const favLabel = pressed
        ? isEn()
          ? "Remove favorite"
          : "取消收藏"
        : isEn()
          ? "Favorite"
          : "收藏";
      return `<li class="home-recommend-item" data-work-id="${escapeHtml(it.id)}">
        <button type="button" class="home-recommend-fav" data-fav-id="${escapeHtml(it.id)}" aria-pressed="${
          pressed ? "true" : "false"
        }" aria-label="${escapeHtml(favLabel)}">${pressed ? "♥" : "♡"}</button>
        <a class="home-recommend-link" href="${escapeHtml(it.href)}">
          ${poster}
          <span class="home-recommend-body">
            <span class="home-recommend-title">${escapeHtml(titleOf(it))}</span>
            <span class="home-recommend-meta">${escapeHtml([year, ratings].filter(Boolean).join(" · "))}</span>
            ${reason}
            ${renderTagsHtml(it)}
          </span>
        </a>
        ${renderParentalHtml(it, note)}
      </li>`;
    })
    .join("");
  return `<ul class="home-recommend-list">${rows}</ul>`;
}

export function summarizeDone(data: RecommendResult) {
  const meta = data.meta ?? {};
  const modelN = data.modelPickCount ?? meta.modelPickCount;
  const padN = data.paddedCount ?? meta.paddedCount;
  const cand = meta.candidateCount;
  const n = data.items?.length ?? data.count ?? 0;
  const intentMsg = data.message;
  if (isEn()) {
    const bits = [`Picked ${n}`];
    if (cand != null) bits.push(`${cand} candidates`);
    if (modelN != null && padN != null && padN > 0) {
      bits.push(`model ${modelN}, padded ${padN}`);
    }
    return bits.join(" · ");
  }
  if (intentMsg && /选出/.test(intentMsg)) return intentMsg;
  const bits = [`选出 ${n} 部`];
  if (cand != null) bits.unshift(`候选 ${cand}`);
  if (modelN != null && padN != null && padN > 0) {
    bits.push(`模型精选 ${modelN} · 补齐 ${padN}`);
  }
  return bits.join(" · ");
}

type StreamHandlers = {
  onEvent: (event: string, payload: RecommendResult) => void;
  signal?: AbortSignal;
};

export type StreamRecommendOpts = {
  limit?: number;
  offset?: number;
  exclude?: string[];
  rerank?: boolean;
};

export async function streamRecommend(
  q: string,
  handlers: StreamHandlers,
  opts: StreamRecommendOpts = {},
) {
  const params = new URLSearchParams();
  params.set("q", q);
  params.set("limit", String(opts.limit ?? 8));
  params.set("stream", "1");
  if (opts.offset && opts.offset > 0) params.set("offset", String(opts.offset));
  if (opts.exclude?.length) params.set("exclude", opts.exclude.join(","));
  if (opts.rerank) params.set("rerank", "1");
  const url = `/api/recommend?${params.toString()}`;
  const res = await fetch(url, {
    credentials: "same-origin",
    headers: { Accept: "text/event-stream" },
    signal: handlers.signal,
  });
  if (!res.ok || !res.body) throw new Error(String(res.status));

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let gotDone = false;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const parts = buffer.split("\n\n");
    buffer = parts.pop() ?? "";

    for (const chunk of parts) {
      const lines = chunk.split("\n");
      let event = "message";
      const dataLines: string[] = [];
      for (const line of lines) {
        if (line.startsWith("event:")) event = line.slice(6).trim();
        else if (line.startsWith("data:")) dataLines.push(line.slice(5).trim());
      }
      if (!dataLines.length) continue;
      let payload: RecommendResult = {};
      try {
        payload = JSON.parse(dataLines.join("\n")) as RecommendResult;
      } catch {
        continue;
      }
      if (event === "done" || event === "error") gotDone = true;
      handlers.onEvent(event, payload);
    }
  }

  if (!gotDone) throw new Error("stream-ended-early");
}
