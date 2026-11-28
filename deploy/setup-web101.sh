#!/usr/bin/env bash
# One-time setup of the Poketree game server on web101 (Ubuntu 18.04, Apache). Safe to run again.
# Run from this folder on the server:  sudo bash setup-web101.sh
# It does not touch the other sites: it adds one Apache site, enables the proxy modules it needs and reloads Apache.
set -euo pipefail
NODE_VERSION=v24.22.3
DOMAIN=poketree.phantasm.biz
HERE="$(cd "$(dirname "$0")" && pwd)"
[ "$(id -u)" = 0 ] || { echo "Run with sudo: sudo bash $0"; exit 1; }

echo "== 1/7 Node $NODE_VERSION (build for older Linux) into /opt/node24"
if ! /opt/node24/bin/node --version 2>/dev/null | grep -qx "$NODE_VERSION"; then
  tmp="$(mktemp -d)"
  base="https://unofficial-builds.nodejs.org/download/release/$NODE_VERSION"
  file="node-$NODE_VERSION-linux-x64-glibc-217.tar.xz"
  curl -fsSL -o "$tmp/$file" "$base/$file"
  curl -fsSL -o "$tmp/SHASUMS256.txt" "$base/SHASUMS256.txt"
  (cd "$tmp" && grep " $file\$" SHASUMS256.txt | sha256sum -c -)
  rm -rf /opt/node24 && mkdir -p /opt/node24
  tar -xJf "$tmp/$file" -C /opt/node24 --strip-components=1
  rm -rf "$tmp"
fi
/opt/node24/bin/node --version

echo "== 2/7 service user, /opt/poketree and /var/www/poketree (owned by deploy, so CI can copy new builds in)"
id poketree >/dev/null 2>&1 || useradd --system --no-create-home --shell /usr/sbin/nologin poketree
mkdir -p /opt/poketree /var/www/poketree && chown deploy:deploy /opt/poketree /var/www/poketree

echo "== 3/7 /etc/poketree.env for the server-only Supabase key (root only)"
if [ ! -f /etc/poketree.env ]; then
  install -m 600 -o root -g root /dev/null /etc/poketree.env
  echo "# SUPABASE_SERVICE_KEY=<service_role key from Supabase>" > /etc/poketree.env
fi

echo "== 4/7 systemd service"
install -m 644 "$HERE/poketree.service" /etc/systemd/system/poketree.service
systemctl daemon-reload
systemctl enable poketree
[ -f /opt/poketree/main.cjs ] && systemctl restart poketree || echo "   (starts after the first deploy copies main.cjs)"

echo "== 5/7 sudo rule: deploy may restart this service only"
visudo -cf "$HERE/sudoers-poketree"
install -m 440 "$HERE/sudoers-poketree" /etc/sudoers.d/poketree

echo "== 6/7 Apache site $DOMAIN"
a2enmod -q proxy proxy_http proxy_wstunnel rewrite
install -m 644 "$HERE/apache-poketree.conf" "/etc/apache2/sites-available/$DOMAIN.conf"
a2ensite -q "$DOMAIN"
apache2ctl configtest
systemctl reload apache2

echo "== 7/7 HTTPS certificate"
ip="$(getent ahostsv4 "$DOMAIN" | awk '{print $1; exit}')"
if [ -n "$ip" ] && hostname -I | tr ' ' '\n' | grep -qx "$ip"; then
  certbot --apache -d "$DOMAIN" --redirect --non-interactive --keep-until-expiring
else
  echo "   $DOMAIN does not point at this server yet ($ip); add the DNS record, then run this script again."
fi
echo "Done."
