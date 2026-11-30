import {
  STAGE_PCT,
  RECOMMEND_Q_KEY,
  isEn,
  renderResultsHtml,
  streamRecommend,
  summarizeDone,
  type RecommendResult,
} from "./recommend-client";
import {
  addFavorite,
  fetchFavoriteIds,
  fetchMe,
  logout,
  removeFavorite,
  requestMagicLink,
  type AuthUser,
} from "./auth-client";

export type ResultView = "reel" | "grid" | "list";

const VIEW_KEY = "playbill-recommend-view";
const VIEWS: ResultView[] = ["reel", "grid", "list"];

function readStoredView(): ResultView {
  try {
    const v = localStorage.getItem(VIEW_KEY);
    if (v === "reel" || v === "grid" || v === "list") return v;
  } catch {
    /* ignore */
  }
  return "reel";
}

function takePendingQuery(): string {
  try {
    const q = sessionStorage.getItem(RECOMMEND_Q_KEY)?.trim() ?? "";
    if (q) sessionStorage.removeItem(RECOMMEND_Q_KEY);
    return q;
  } catch {
    return "";
  }
}

function init() {
  const root = document.getElementById("recommend-page");
  const form = document.getElementById("recommend-form") as HTMLFormElement | null;
  const input = document.getElementById("recommend-q") as HTMLTextAreaElement | null;
  const submit = document.getElementById("recommend-submit") as HTMLButtonElement | null;
  const chips = document.getElementById("recommend-chips");
  const progress = document.getElementById("recommend-progress");
  const bar = progress?.querySelector(".home-recommend-bar") as HTMLElement | null;
  const fill = document.getElementById("recommend-bar-fill");
  const log = document.getElementById("recommend-log");
  const statusRow = document.getElementById("recommend-status-row");
  const summary = document.getElementById("recommend-log-summary");
  const viewToggle = document.getElementById("recommend-view-toggle");
  const results = document.getElementById("recommend-results");
  const moreWrap = document.getElementById("recommend-more-wrap");
  const moreBtn = document.getElementById("recommend-more") as HTMLButtonElement | null;
  const authEl = document.getElementById("recommend-auth");
  const loginDialog = document.getElementById("recommend-login-dialog") as HTMLDialogElement | null;
  const loginForm = document.getElementById("recommend-login-form") as HTMLFormElement | null;
  const loginEmail = document.getElementById("recommend-login-email") as HTMLInputElement | null;
  const loginStatus = document.getElementById("recommend-login-status");
  const loginCancel = document.getElementById("recommend-login-cancel");
  const loginBtn = document.getElementById("recommend-login-btn");
  if (
    !root ||
    !form ||
    !input ||
    !submit ||
    !chips ||
    !progress ||
    !bar ||
    !fill ||
    !log ||
    !statusRow ||
    !summary ||
    !viewToggle ||
    !results ||
    !moreWrap ||
    !moreBtn ||
    !authEl ||
    !loginDialog ||
    !loginForm ||
    !loginEmail ||
    !loginStatus ||
    !loginCancel ||
    !loginBtn
  ) {
    return;
  }

  let abort: AbortController | null = null;
  let pulseTimer: number | null = null;
  let intentLine = "";
  let activeQuery = "";
  let nextOffset = 0;
  let view: ResultView = readStoredView();
  let user: AuthUser | null = null;
  let favoriteIds = new Set<string>();
  let lastPayload: RecommendResult | null = null;

  function applyView(next: ResultView) {
    view = next;
    results.dataset.view = next;
    viewToggle.querySelectorAll<HTMLButtonElement>(".recommend-view-btn").forEach((btn) => {
      btn.setAttribute("aria-pressed", String(btn.dataset.view === next));
    });
    try {
      localStorage.setItem(VIEW_KEY, next);
    } catch {
      /* ignore */
    }
  }
  applyView(view);

  function setHasResults(on: boolean) {
    root.classList.toggle("has-results", on);
    document.body.classList.toggle("recommend-has-results", on);
    chips.hidden = on;
  }

  function syncPlaceholder() {
    input.placeholder = isEn() ? (input.dataset.phEn ?? "") : (input.dataset.phZh ?? "");
  }
  syncPlaceholder();
  document.addEventListener("playbill-lang", syncPlaceholder);

  function renderAuth() {
    authEl.innerHTML = "";
    if (user) {
      const email = document.createElement("span");
      email.className = "recommend-auth-email";
      email.textContent = user.email;
      email.title = user.email;
      const out = document.createElement("button");
      out.type = "button";
      out.textContent = isEn() ? "Sign out" : "退出";
      out.addEventListener("click", async () => {
        await logout();
        user = null;
        favoriteIds = new Set();
        renderAuth();
        if (lastPayload) paintResults(lastPayload);
      });
      authEl.append(email, out);
    } else {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.id = "recommend-login-btn";
      btn.innerHTML = `<span class="zh">登录</span><span class="en">Sign in</span>`;
      btn.addEventListener("click", () => openLogin());
      authEl.append(btn);
    }
  }

  function openLogin() {
    loginStatus.textContent = "";
    loginEmail.value = "";
    loginDialog.showModal();
    loginEmail.focus();
  }

  loginCancel.addEventListener("click", () => loginDialog.close());
  loginForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const email = loginEmail.value.trim();
    if (!email) return;
    loginStatus.textContent = isEn() ? "Sending…" : "发送中…";
    try {
      const res = await requestMagicLink(email);
      if (res.devLink) {
        loginStatus.innerHTML = isEn()
          ? `Dev mode — <a href="${res.devLink}">open magic link</a>`
          : `开发模式 — <a href="${res.devLink}">打开登录链接</a>`;
      } else {
        loginStatus.textContent = isEn()
          ? "Check your email for the sign-in link."
          : "请查收邮箱里的登录链接。";
      }
    } catch (err) {
      loginStatus.textContent = isEn()
        ? `Could not send: ${(err as Error).message}`
        : `发送失败：${(err as Error).message}`;
    }
  });

  async function refreshAuth() {
    user = await fetchMe();
    favoriteIds = user ? await fetchFavoriteIds() : new Set();
    renderAuth();
  }

  function setBusy(busy: boolean) {
    submit.disabled = busy;
    moreBtn.disabled = busy;
    input.readOnly = busy;
    root.classList.toggle("is-busy", busy);
    root.querySelectorAll<HTMLButtonElement | HTMLAnchorElement>(".home-recommend-chip").forEach((el) => {
      if (el instanceof HTMLButtonElement) el.disabled = busy;
      else el.setAttribute("aria-disabled", String(busy));
    });
    viewToggle.querySelectorAll<HTMLButtonElement>(".recommend-view-btn").forEach((btn) => {
      btn.disabled = busy;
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
    statusRow.hidden = true;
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
    statusRow.hidden = false;
    summary.textContent = text;
    progress.classList.add("is-done");
  }

  function paintResults(payload: RecommendResult) {
    lastPayload = payload;
    results.innerHTML = renderResultsHtml(payload, { favoriteIds });
    results.hidden = false;
    const hasItems = (payload.items?.length ?? 0) > 0;
    setHasResults(hasItems || Boolean(payload.emptyReason || payload.meta?.emptyReason));
    viewToggle.hidden = !hasItems;
  }

  results.addEventListener("click", async (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>(".home-recommend-fav");
    if (!btn) return;
    e.preventDefault();
    e.stopPropagation();
    const workId = btn.dataset.favId;
    if (!workId) return;
    if (!user) {
      openLogin();
      return;
    }
    const on = btn.getAttribute("aria-pressed") === "true";
    btn.disabled = true;
    try {
      if (on) {
        await removeFavorite(workId);
        favoriteIds.delete(workId);
        btn.setAttribute("aria-pressed", "false");
        btn.textContent = "♡";
      } else {
        await addFavorite(workId);
        favoriteIds.add(workId);
        btn.setAttribute("aria-pressed", "true");
        btn.textContent = "♥";
      }
    } catch (err) {
      if ((err as Error).message === "login required") openLogin();
    } finally {
      btn.disabled = false;
    }
  });

  function resetRun({ keepResults = false } = {}) {
    clearPulse();
    abort?.abort();
    abort = null;
    if (!keepResults) {
      intentLine = "";
      results.innerHTML = "";
      results.hidden = true;
      moreWrap.hidden = true;
      lastPayload = null;
      setHasResults(false);
      viewToggle.hidden = true;
    }
    log.innerHTML = "";
    log.hidden = false;
    statusRow.hidden = true;
    summary.textContent = "";
    progress.hidden = false;
    progress.classList.remove("is-done");
    setProgress(0, false);
  }

  function showMore(visible: boolean) {
    moreWrap.hidden = !visible;
  }

  async function runRecommend(q: string, { offset = 0, refreshing = false } = {}) {
    const trimmed = q.trim();
    if (!trimmed) return;
    input.value = trimmed;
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
              paintResults(payload);
              const meta = payload.meta ?? {};
              nextOffset = meta.nextOffset ?? 0;
              const n = payload.items?.length ?? 0;
              const cand = meta.candidateCount ?? 0;
              const canMore = n > 0 && cand > n;
              showMore(canMore || (n > 0 && cand > 0 && Boolean(meta.hasMore)));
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

  viewToggle.querySelectorAll<HTMLButtonElement>(".recommend-view-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const next = btn.dataset.view as ResultView | undefined;
      if (!next || !VIEWS.includes(next) || next === view) return;
      applyView(next);
    });
  });

  moreBtn.addEventListener("click", () => {
    const q = activeQuery || input.value.trim();
    if (!q) return;
    void runRecommend(q, {
      offset: nextOffset,
      refreshing: true,
    });
  });

  void refreshAuth().then(() => {
    const params = new URLSearchParams(location.search);
    if (params.get("login") === "ok") {
      params.delete("login");
      const next = `${location.pathname}${params.toString() ? `?${params}` : ""}${location.hash}`;
      history.replaceState({}, "", next);
    }
  });

  const pending = takePendingQuery();
  if (pending) {
    input.value = pending;
    void runRecommend(pending);
  }
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", init);
} else {
  init();
}
