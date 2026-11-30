import { isEn, RECOMMEND_Q_KEY, recommendUrl } from "./recommend-client";

function init() {
  const root = document.getElementById("home-recommend");
  const form = document.getElementById("home-recommend-form") as HTMLFormElement | null;
  const input = document.getElementById("home-recommend-q") as HTMLTextAreaElement | null;
  if (!root || !form || !input) return;

  function syncPlaceholder() {
    input.placeholder = isEn() ? (input.dataset.phEn ?? "") : (input.dataset.phZh ?? "");
  }
  syncPlaceholder();
  document.addEventListener("playbill-lang", syncPlaceholder);

  function go(q: string) {
    const trimmed = q.trim();
    if (!trimmed) return;
    try {
      sessionStorage.setItem(RECOMMEND_Q_KEY, trimmed);
    } catch {
      /* ignore */
    }
    location.assign(recommendUrl());
  }

  form.addEventListener("submit", (e) => {
    e.preventDefault();
    go(input.value);
  });

  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      form.requestSubmit();
    }
  });

  root.querySelectorAll<HTMLAnchorElement>(".home-recommend-chip").forEach((a) => {
    a.addEventListener("click", (e) => {
      const q = isEn() ? a.dataset.qEn : a.dataset.qZh;
      if (!q) return;
      e.preventDefault();
      go(q);
    });
  });
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", init);
} else {
  init();
}
