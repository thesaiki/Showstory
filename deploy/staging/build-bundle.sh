#!/usr/bin/env bash
# Builds the staging package: the API bundled into single files, its migrations, and the
# exported web app. The server downloads this one file on first boot.
#
#   deploy/staging/build-bundle.sh [out-dir]   -> <out-dir>/showstory-staging.tgz + .sha256
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
OUT="${1:-$ROOT/deploy/staging/out}"
STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT

echo "› web app (served by the API from the same address)"
(cd "$ROOT/apps/mobile" && EXPO_OFFLINE=1 EXPO_NO_TELEMETRY=1 EXPO_PUBLIC_API_URL=same-origin pnpm -s expo export -p web --output-dir "$STAGE/web" >/dev/null)

echo "› api bundle"
mkdir -p "$STAGE/api/dist"
BANNER="import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);"
(cd "$ROOT/apps/api" && for entry in server seed migrate; do
  pnpm -s exec esbuild "src/$entry.ts" --bundle --platform=node --format=esm --target=node22 \
    --external:pg-native --banner:js="$BANNER" --outfile="$STAGE/api/dist/$entry.mjs" --log-level=warning
done)
cp -r "$ROOT/apps/api/migrations" "$STAGE/api/migrations"
git -C "$ROOT" rev-parse --short HEAD > "$STAGE/VERSION" 2>/dev/null || echo unknown > "$STAGE/VERSION"

mkdir -p "$OUT"
tar -C "$STAGE" -czf "$OUT/showstory-staging.tgz" .
(cd "$OUT" && sha256sum showstory-staging.tgz | cut -d' ' -f1 > showstory-staging.tgz.sha256)
echo "› $(du -h "$OUT/showstory-staging.tgz" | cut -f1)  $OUT/showstory-staging.tgz  sha256 $(cat "$OUT/showstory-staging.tgz.sha256")"
