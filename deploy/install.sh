#!/usr/bin/env bash
# Instalacja AI City na świeżym serwerze Ubuntu 22.04/24.04. Uruchom jako root:
#   sudo bash deploy/install.sh
set -euo pipefail
SRC="$(cd "$(dirname "$0")/.." && pwd)"
DEST=/opt/ai-city

echo "== 1/5 Node.js 22 =="
if ! command -v node >/dev/null || [ "$(node -p 'process.versions.node.split(".")[0]')" -lt 20 ]; then
  apt-get update -y
  apt-get install -y ca-certificates curl gnupg build-essential python3
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y nodejs
fi

echo "== Czcionki do wykresów (polskie znaki) =="
apt-get install -y fonts-dejavu-core >/dev/null

echo "== 2/5 Użytkownik systemowy 'aicity' (bez logowania) =="
id aicity >/dev/null 2>&1 || useradd --system --create-home --home-dir /home/aicity --shell /usr/sbin/nologin aicity

echo "== 3/5 Pliki do $DEST =="
mkdir -p "$DEST"
if [ "$SRC" != "$DEST" ]; then
  cp -a "$SRC"/. "$DEST"/
  rm -rf "$DEST/node_modules" "$DEST/data"
fi
cd "$DEST"
[ -f .env ] || { cp .env.example .env; chmod 600 .env; echo ">> Utworzono $DEST/.env — UZUPEŁNIJ klucze (nano $DEST/.env)"; }
chown -R aicity:aicity "$DEST"

echo "== 4/5 Zależności =="
sudo -u aicity npm ci --omit=dev 2>/dev/null || sudo -u aicity npm install

echo "== 5/5 Usługa systemd =="
cp deploy/ai-city.service /etc/systemd/system/ai-city.service
systemctl daemon-reload
systemctl enable --now ai-city
sleep 3
systemctl --no-pager status ai-city | head -n 12
echo
echo "Gotowe. Logi: journalctl -u ai-city -f   |   Restart po zmianie .env: systemctl restart ai-city"
