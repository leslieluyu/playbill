import {
  STAGE_PCT,
  isEn,
  recommendUrl,
  renderResultsHtml,
  streamRecommend,
  summarizeDone,
  type RecommendResult,
} from "./recommend-client";

function init() {
  const root = document.getElementById("recommend-page");
  const form = document.getElementById("recommend-form") as HTMLFormElement | null;
  const input = document.getElementById("recommend-q") as HTMLTextAreaElement | null;
  const submit = document.getElementById("recommend-submit") as HTMLButtonElement | null;
  const progress = document.getElementById("recommend-progress");
  const bar = progress?.querySelector(".home-recommend-bar") as HTMLElement | null;
  const fill = document.getElementById("recommend-bar-fill");
  const log = document.getElementById("recommend-log");
  const summary = document.getElementById("recommend-log-summary");
  const results = document.getElementById("recommend-results");
  const moreWrap = document.getElementById("recommend-more-wrap");
  const moreBtn = document.getElementById("recommend-more") as HTMLButtonElement | null;
  if (
    !root ||
    !form ||
    !input ||
    !submit ||
    !progress ||
    !bar ||
    !fill ||
    !log ||
    !summary ||
    !results ||
    !moreWrap ||
    !moreBtn
  ) {
    return;
  }

  let abort: AbortController | null = null;
  let pulseTimer: number | null = null;
  let intentLine = "";
  let activeQuery = "";
  let nextOffset = 0;

  function syncPlaceholder() {
    input.placeholder = isEn() ? (input.dataset.phEn ?? "") : (input.dataset.phZh ?? "");
  }
  syncPlaceholder();
  document.addEventListener("playbill-lang", syncPlaceholder);

  function setBusy(busy: boolean) {
    submit.disabled = busy;
    moreBtn.disabled = busy;
    input.readOnly = busy;
    root.classList.toggle("is-busy", busy);
    root.querySelectorAll<HTMLButtonElement | HTMLAnchorElement>(".home-recommend-chip").forEach((el) => {
      if (el instanceof HTMLButtonElement) el.disabled = busy;
      else el.setAttribute("aria-disabled", String(busy));
    });
  }

  function setProgress(pct: number, pulsing = false) {
    const v = Math.max(0, Math.min(100, pct));
    fill.style.width = `${v}%`;
    bar.setAttribute("aria-valuenow", String(Math.round(v)));
    bar.classList.toggle("is-pulsing", pulsing);
  }

  function clearPulse() {
    if (pulseTimer != null) {
      window.clearInterval(pulseTimer);
      pulseTimer = null;
    }
    bar.classList.remove("is-pulsing");
  }

  function startRerankPulse() {
    clearPulse();
    let wobble = 0;
    pulseTimer = window.setInterval(() => {
      wobble = (wobble + 1) % 8;
      setProgress(STAGE_PCT.rerank + Math.min(12, wobble * 1.5), true);
    }, 900);
  }

  function appendLog(text: string, kind = "info") {
    log.hidden = false;
    summary.hidden = true;
    const line = document.createElement("div");
    line.className = `home-recommend-log-line home-recommend-log-line--${kind}`;
    const stamp = document.createElement("span");
    stamp.className = "home-recommend-log-stamp";
    stamp.textContent = "›";
    const body = document.createElement("span");
    body.className = "home-recommend-log-text";
    body.textContent = text;
    line.append(stamp, body);
    log.appendChild(line);
    log.scrollTop = log.scrollHeight;
  }

  function collapseLog(text: string) {
    log.innerHTML = "";
    log.hidden = true;
    summary.hidden = false;
    summary.textContent = text;
    progress.classList.add("is-done");
  }

  function resetRun({ keepResults = false } = {}) {
    clearPulse();
    abort?.abort();
    abort = null;
    if (!keepResults) {
      intentLine = "";
      results.innerHTML = "";
      results.hidden = true;
      moreWrap.hidden = true;
    }
    log.innerHTML = "";
    log.hidden = false;
    summary.hidden = true;
    summary.textContent = "";
    progress.hidden = false;
    progress.classList.remove("is-done");
    setProgress(0, false);
  }

  function goToQuery(q: string, replace = false) {
    const url = recommendUrl(q);
    if (replace) history.replaceState(null, "", url);
    else if (location.pathname + location.search !== url) {
      history.pushState(null, "", url);
    }
  }

  function showMore(visible: boolean) {
    moreWrap.hidden = !visible;
  }

  async function runRecommend(
    q: string,
    { pushUrl = true, offset = 0, refreshing = false } = {},
  ) {
    const trimmed = q.trim();
    if (!trimmed) return;
    input.value = trimmed;
    if (pushUrl && !refreshing) goToQuery(trimmed, false);
    document.title = isEn() ? `Recommend · ${trimmed}` : `荐片 · ${trimmed}`;

    if (!refreshing) {
      activeQuery = trimmed;
      nextOffset = 0;
    }

    resetRun({ keepResults: refreshing });
    setBusy(true);
    appendLog(
      refreshing
        ? isEn()
          ? "Another batch…"
          : "换一批…"
        : isEn()
          ? "Starting…"
          : "开始…",
    );

    abort = new AbortController();
    try {
      await streamRecommend(
        trimmed,
        {
          signal: abort.signal,
          onEvent(event, payload) {
            const pct = STAGE_PCT[event] ?? 50;
            if (event === "rerank") startRerankPulse();
            else {
              clearPulse();
              setProgress(pct, false);
            }

            if (event === "intent" && payload.message) intentLine = payload.message;

            if (payload.message && event !== "done") {
              appendLog(payload.message, event === "error" ? "error" : "info");
            }

            if (event === "done") {
              clearPulse();
              setProgress(100, false);
              const parts = [intentLine, summarizeDone(payload)].filter(Boolean);
              collapseLog(parts.join(" · "));
              results.innerHTML = renderResultsHtml(payload);
              results.hidden = false;
              const meta = payload.meta ?? {};
              nextOffset = meta.nextOffset ?? 0;
              // Show when there is (or was) a larger pool to page / wrap through.
              const canMore =
                (payload.items?.length ?? 0) > 0 && (meta.candidateCount ?? 0) > (payload.items?.length ?? 0);
              showMore(canMore);
              if (refreshing) {
                results.scrollIntoView({ behavior: "smooth", block: "start" });
              }
            } else if (event === "error") {
              clearPulse();
              setProgress(100, false);
              showMore(false);
              appendLog(
                payload.detail
                  ? `${payload.message ?? (isEn() ? "Unavailable" : "推荐暂时不可用")} (${payload.detail})`
                  : payload.message ?? (isEn() ? "Recommendation unavailable." : "推荐暂时不可用"),
                "error",
              );
            }
          },
        },
        { offset },
      );
    } catch (e) {
      if ((e as Error).name === "AbortError") return;
      clearPulse();
      setProgress(100, false);
      showMore(false);
      const msg =
        (e as Error).message === "stream-ended-early"
          ? isEn()
            ? "Stream ended early."
            : "连接提前结束。"
          : isEn()
            ? "Recommendation unavailable. Is the local model running?"
            : "推荐暂时不可用，请确认本地模型服务已启动。";
      appendLog(msg, "error");
    } finally {
      setBusy(false);
      clearPulse();
    }
  }

  form.addEventListener("submit", (e) => {
    e.preventDefault();
    void runRecommend(input.value);
  });

  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      form.requestSubmit();
    }
  });

  root.querySelectorAll<HTMLButtonElement>(".home-recommend-chip").forEach((btn) => {
    btn.addEventListener("click", () => {
      const q = isEn() ? btn.dataset.qEn : btn.dataset.qZh;
      if (!q) return;
      void runRecommend(q);
    });
  });

  moreBtn.addEventListener("click", () => {
    const q = activeQuery || input.value.trim();
    if (!q) return;
    void runRecommend(q, {
      pushUrl: false,
      offset: nextOffset,
      refreshing: true,
    });
  });

  window.addEventListener("popstate", () => {
    const q = new URLSearchParams(location.search).get("q")?.trim() ?? "";
    input.value = q;
    if (q) void runRecommend(q, { pushUrl: false });
    else {
      abort?.abort();
      progress.hidden = true;
      results.hidden = true;
      results.innerHTML = "";
      moreWrap.hidden = true;
    }
  });

  const initial = new URLSearchParams(location.search).get("q")?.trim() ?? "";
  if (initial) {
    input.value = initial;
    void runRecommend(initial, { pushUrl: true });
  }
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", init);
} else {
  init();
}
