export type AuthUser = { id: number; email: string };

export async function fetchMe(): Promise<AuthUser | null> {
  const res = await fetch("/api/auth/me", { credentials: "same-origin" });
  if (!res.ok) return null;
  const data = (await res.json()) as { user: AuthUser | null };
  return data.user ?? null;
}

export async function requestMagicLink(email: string): Promise<{ via: string; devLink?: string }> {
  const res = await fetch("/api/auth/request", {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || String(res.status));
  return data;
}

export async function logout(): Promise<void> {
  await fetch("/api/auth/logout", { method: "POST", credentials: "same-origin" });
}

export async function fetchFavoriteIds(): Promise<Set<string>> {
  const res = await fetch("/api/favorites", { credentials: "same-origin" });
  if (res.status === 401) return new Set();
  if (!res.ok) return new Set();
  const data = (await res.json()) as { items?: { workId: string }[] };
  return new Set((data.items ?? []).map((x) => x.workId));
}

export async function addFavorite(workId: string): Promise<void> {
  const res = await fetch("/api/favorites", {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ workId }),
  });
  if (res.status === 401) throw new Error("login required");
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error((data as { error?: string }).error || String(res.status));
  }
}

export async function removeFavorite(workId: string): Promise<void> {
  const res = await fetch(`/api/favorites/${encodeURIComponent(workId)}`, {
    method: "DELETE",
    credentials: "same-origin",
  });
  if (res.status === 401) throw new Error("login required");
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error((data as { error?: string }).error || String(res.status));
  }
}
