#!/usr/bin/env bash
# Build static site into dist/ (live nginx root) and refresh FTS / restart API.
# No rsync to /home/luyu/services/playbill — that path is outside the agent sandbox.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
STATIC="${PLAYBILL_STATIC:-$ROOT/dist}"

cd "$ROOT"
npm run build
npm run build-search-fts

if [[ "$STATIC" != "$ROOT/dist" ]]; then
  echo "Syncing dist/ → $STATIC"
  rsync -a --delete dist/ "$STATIC/"
fi

if [[ -f /etc/systemd/system/playbill.service ]] && command -v systemctl >/dev/null && systemctl is-system-running &>/dev/null; then
  if systemctl restart playbill.service; then
    echo "playbill.service restarted"
  else
    echo "WARN: could not restart playbill.service (need host systemd / sudo)"
  fi
else
  # Agent / non-systemd fallback: restart local API on :8797 if we started it
  if curl -sf --connect-timeout 1 http://127.0.0.1:8797/api/health >/dev/null; then
    echo "API already healthy on :8797"
  else
    echo "WARN: API not reachable on :8797 — start playbill-serve or playbill.service"
  fi
fi

echo "Deployed → $STATIC"
