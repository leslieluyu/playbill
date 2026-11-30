#!/usr/bin/env bash
# One-time host setup: make live site = repo dist/ so the agent can deploy
# without writing outside the Cursor workspace (and without sudo from the agent).
#
# Run in a normal terminal on the NUC (not inside the agent):
#   bash scripts/empower-agent-deploy.sh
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
CONF_SRC="$ROOT/deploy/playbill.icdp.uk.conf"
CONF_DST=/etc/nginx/sites-available/playbill.icdp.uk.conf

if [[ "$(id -u)" -ne 0 ]]; then
  exec sudo bash "$0" "$@"
fi

echo "Installing nginx site → root $ROOT/dist"
install -m 644 "$CONF_SRC" "$CONF_DST"
ln -sfn "$CONF_DST" /etc/nginx/sites-enabled/playbill.icdp.uk.conf

if [[ -f /etc/systemd/system/playbill.service ]] || [[ -f "$ROOT/deploy/playbill.service" ]]; then
  echo "Installing playbill.service (PLAYBILL_STATIC=$ROOT/dist)"
  # Ensure unit points at dist
  sed "s|Environment=PLAYBILL_STATIC=.*|Environment=PLAYBILL_STATIC=$ROOT/dist|" \
    "$ROOT/deploy/playbill.service" > /etc/systemd/system/playbill.service
  systemctl daemon-reload
  systemctl enable playbill.service
  systemctl restart playbill.service || true
fi

nginx -t
systemctl reload nginx || nginx -s reload

echo
echo "OK. Live root is now $ROOT/dist"
echo "Agent workflow: npm run build  (no rsync to services/ needed)"
echo "Optional cleanup later: stop using /home/luyu/services/playbill"
