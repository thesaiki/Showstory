#!/usr/bin/env bash
# Staging on Akamai Cloud (Linode), Toronto. Uses only the Linode API: no SSH is needed or
# opened. The server downloads the package from a short-lived Object Storage link.
#
#   provision.sh plan           show what would be created and what it costs (no changes)
#   provision.sh up --yes       create bucket (if needed), firewall and server, then boot
#   provision.sh status         show the server and its address
#   provision.sh down --yes     delete the server and firewall (the bucket is kept)
#
# Auth: the Linode token is injected by the session's network proxy for api.linode.com, or
# read from LINODE_TOKEN if set. It is never printed or written to disk.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
OUT="$HERE/out"
STATE="$OUT/state.json"
API="https://api.linode.com/v4"

REGION="ca-central"          # Toronto: all personal data lives here
TYPE="${STAGING_TYPE:-g6-standard-1}"   # 2 GB shared CPU
IMAGE="linode/ubuntu24.04"
LABEL="showstory-staging"
FW_LABEL="showstory-staging-fw"
OBJ_REGION="us-ord"          # Object Storage isn't offered in Toronto. Holds the app package only, no personal data.

CMD="${1:-plan}"
YES="${2:-}"

api() { # method path [json-body]
  local m="$1" p="$2" body="${3:-}"
  local args=(-sS --fail-with-body -X "$m" -H "Authorization: Bearer ${LINODE_TOKEN:-injected-by-proxy}" -H "Content-Type: application/json")
  [ -n "$body" ] && args+=(--data "$body")
  curl "${args[@]}" "$API$p"
}
py() { python3 -I -c "$1"; }
jget() { py "import json,sys; d=json.load(sys.stdin); print($1)"; }

state_get() { [ -f "$STATE" ] && python3 -I -c "import json,sys; print(json.load(open(sys.argv[1])).get(sys.argv[2],''))" "$STATE" "$1" || true; }
state_set() {
  mkdir -p "$OUT"
  python3 -I - "$STATE" "$1" "$2" <<'PY'
import json, os, sys
p, k, v = sys.argv[1:4]
d = json.load(open(p)) if os.path.exists(p) else {}
d[k] = v
old = os.umask(0o077)
json.dump(d, open(p, "w"), indent=2)
os.umask(old)
PY
}

price() {
  curl -sS "$API/linode/types/$TYPE" | jget "d['label'] + ' — US\$' + str(next((r['monthly'] for r in d.get('region_prices', []) if r['id']=='$REGION'), d['price']['monthly'])) + '/month'"
}

find_linode() { api GET "/linode/instances?page_size=500" | jget "next((str(x['id']) for x in d['data'] if x['label']=='$LABEL'), '')"; }
find_fw() { api GET "/networking/firewalls?page_size=500" | jget "next((str(x['id']) for x in d['data'] if x['label']=='$FW_LABEL'), '')"; }

case "$CMD" in
plan)
  echo "Staging plan (no changes made)"
  echo "  server:   $LABEL in $REGION (Toronto), $(price), image $IMAGE"
  echo "  firewall: $FW_LABEL: inbound only TCP 80 and 443; SSH closed; outbound open"
  echo "  package:  Object Storage bucket in $OBJ_REGION (Chicago) holding the app package only."
  echo "            Turning on Object Storage costs US\$5/month (Akamai's base charge) until cancelled."
  echo "  address:  https://<server-ip-with-dashes>.ip.linodeusercontent.com"
  echo "  sign-in:  test accounts @showingstory.test with a staging-only code"
  if api GET /profile >/dev/null 2>&1; then echo "  token:    OK"; else echo "  token:    NOT AVAILABLE (add the Linode token for api.linode.com)"; fi
  [ -f "$OUT/showstory-staging.tgz" ] && echo "  bundle:   $(du -h "$OUT/showstory-staging.tgz" | cut -f1), sha256 $(cat "$OUT/showstory-staging.tgz.sha256")" || echo "  bundle:   not built yet (run build-bundle.sh)"
  ;;

up)
  [ "$YES" = "--yes" ] || { echo "Refusing to create paid resources without --yes. Run 'plan' first." >&2; exit 2; }
  [ -f "$OUT/showstory-staging.tgz" ] || { echo "Build the package first: deploy/staging/build-bundle.sh" >&2; exit 2; }
  [ -z "$(find_linode)" ] || { echo "$LABEL already exists. Use 'status', or 'down --yes' first." >&2; exit 2; }

  BUCKET="$(state_get bucket)"
  if [ -z "$BUCKET" ]; then
    BUCKET="showstory-stg-$(openssl rand -hex 4)"   # bucket names are global per region
    echo "› creating bucket $BUCKET in $OBJ_REGION"
    api POST /object-storage/buckets "{\"region\":\"$OBJ_REGION\",\"label\":\"$BUCKET\"}" >/dev/null
    state_set bucket "$BUCKET"
  fi

  SHA="$(cat "$OUT/showstory-staging.tgz.sha256")"
  NAME="showstory-staging-$SHA.tgz"
  echo "› uploading package"
  PUT_URL=$(api POST "/object-storage/buckets/$OBJ_REGION/$BUCKET/object-url" \
    "{\"name\":\"$NAME\",\"method\":\"PUT\",\"content_type\":\"application/gzip\",\"expires_in\":900}" | jget "d['url']")
  curl -sS --fail-with-body -X PUT -H "Content-Type: application/gzip" --upload-file "$OUT/showstory-staging.tgz" "$PUT_URL" >/dev/null
  GET_URL=$(api POST "/object-storage/buckets/$OBJ_REGION/$BUCKET/object-url" \
    "{\"name\":\"$NAME\",\"method\":\"GET\",\"expires_in\":86400}" | jget "d['url']")

  FW="$(find_fw)"
  if [ -z "$FW" ]; then
    echo "› creating firewall"
    FW=$(api POST /networking/firewalls '{
      "label":"'"$FW_LABEL"'",
      "rules":{"inbound_policy":"DROP","outbound_policy":"ACCEPT","inbound":[
        {"label":"https","action":"ACCEPT","protocol":"TCP","ports":"443","addresses":{"ipv4":["0.0.0.0/0"],"ipv6":["::/0"]}},
        {"label":"http-acme","action":"ACCEPT","protocol":"TCP","ports":"80","addresses":{"ipv4":["0.0.0.0/0"],"ipv6":["::/0"]}}]},
      "tags":["showstory","staging"]}' | jget "d['id']")
  fi

  CODE="$(state_get test_login_code)"
  [ -n "$CODE" ] || { CODE=$(python3 -I -c "import secrets; print(f'{secrets.randbelow(10**6):06d}')"); state_set test_login_code "$CODE"; }

  DEPLOYENV=$(printf 'BUNDLE_URL=%q\nBUNDLE_SHA256=%s\nTEST_LOGIN_CODE=%s\n' "$GET_URL" "$SHA" "$CODE")
  USERDATA=$(python3 -I - "$HERE" "$DEPLOYENV" <<'PY'
import base64, sys, pathlib
here, deployenv = sys.argv[1], sys.argv[2]
b = lambda s: base64.b64encode(s if isinstance(s, bytes) else s.encode()).decode()
t = pathlib.Path(here, "cloud-init.tmpl.yaml").read_text()
for key, f in (("COMPOSE", "compose.yaml"), ("CADDY", "Caddyfile"), ("START", "start.sh")):
    t = t.replace(f"__{key}_B64__", b(pathlib.Path(here, f).read_bytes()))
t = t.replace("__DEPLOYENV_B64__", b(deployenv + "\n"))
ud = b(t)
assert len(ud) < 65535, f"user data too large: {len(ud)}"
print(ud)
PY
)
  ROOTPW=$(openssl rand -base64 33)   # required by the API; never stored or shown, SSH is closed anyway

  echo "› creating server $LABEL ($TYPE, $REGION)"
  BODY=$(python3 -I - "$TYPE" "$REGION" "$IMAGE" "$LABEL" "$FW" "$USERDATA" "$ROOTPW" <<'PY'
import json, sys
t, r, img, label, fw, ud, pw = sys.argv[1:8]
print(json.dumps({"type": t, "region": r, "image": img, "label": label, "root_pass": pw, "firewall_id": int(fw),
  "metadata": {"user_data": ud}, "tags": ["showstory", "staging"], "backups_enabled": False, "booted": True}))
PY
)
  RES=$(api POST /linode/instances "$BODY")
  ID=$(echo "$RES" | jget "d['id']")
  IP=$(echo "$RES" | jget "d['ipv4'][0]")
  state_set linode_id "$ID"
  state_set site "${IP//./-}.ip.linodeusercontent.com"
  echo "› created: id $ID, ip $IP"
  echo "  address (live in ~5 minutes, once packages install and the certificate is issued):"
  echo "  https://${IP//./-}.ip.linodeusercontent.com"
  echo "  test sign-in code saved in $STATE"
  ;;

status)
  ID="$(find_linode)"
  [ -n "$ID" ] || { echo "No $LABEL server."; exit 0; }
  api GET "/linode/instances/$ID" | jget "f\"{d['label']}: {d['status']} · {d['type']} · {d['region']} · {d['ipv4'][0]} · created {d['created']}\""
  echo "address: https://$(state_get site)"
  ;;

down)
  [ "$YES" = "--yes" ] || { echo "Refusing to delete without --yes." >&2; exit 2; }
  ID="$(find_linode)"; FW="$(find_fw)"
  [ -n "$ID" ] && { echo "› deleting server $ID"; api DELETE "/linode/instances/$ID" >/dev/null; }
  [ -n "$FW" ] && { sleep 5; echo "› deleting firewall $FW"; api DELETE "/networking/firewalls/$FW" >/dev/null; }
  echo "Done. The Object Storage bucket $(state_get bucket) is kept; cancel Object Storage in Cloud Manager to stop its charge."
  ;;

*) echo "usage: $0 plan|up --yes|status|down --yes" >&2; exit 2 ;;
esac
