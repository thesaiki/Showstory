#!/usr/bin/env bash
# Runs on the staging server at first boot (from cloud-init). Downloads the package,
# checks its sha256, creates secrets once, and starts the stack. Safe to run again.
set -euo pipefail
cd /opt/showstory
# shellcheck disable=SC1091
source ./deploy.env   # BUNDLE_URL, BUNDLE_SHA256, TEST_LOGIN_CODE (written by provision.sh)

curl -fsSL --retry 5 --retry-delay 3 "$BUNDLE_URL" -o bundle.tgz
echo "$BUNDLE_SHA256  bundle.tgz" | sha256sum -c -
rm -rf app.new && mkdir app.new && tar -xzf bundle.tgz -C app.new
rm -rf app && mv app.new app

if [ ! -f .env ]; then
  # Akamai gives every server a public name: <ip-with-dashes>.ip.linodeusercontent.com
  IP=$(hostname -I | tr ' ' '\n' | grep -E '^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$' \
       | grep -vE '^(10\.|127\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.)' | head -1)
  umask 077
  {
    echo "POSTGRES_PASSWORD=$(openssl rand -hex 24)"
    echo "JWT_SECRET=$(openssl rand -hex 32)"
    echo "TEST_LOGIN_CODE=$TEST_LOGIN_CODE"
    echo "SITE_ADDRESS=${SITE_ADDRESS_OVERRIDE:-${IP//./-}.ip.linodeusercontent.com}"
  } > .env
fi

systemctl enable --now docker
docker compose up -d
