#!/usr/bin/env bash
# CI/e2e-only: upload synthetic PNGs to local Supabase Storage at the paths the seeds record in onzio.media_assets /
# onzio.site_branding (SQL seeds cannot create storage objects). Loopback only; uses the local demo service key.
#
#   SUPABASE_TEST_URL=http://127.0.0.1:54321 SUPABASE_TEST_SERVICE_ROLE_KEY=... bash tests/browser/e2e-seed/upload-media.sh
set -euo pipefail

: "${SUPABASE_TEST_URL:?SUPABASE_TEST_URL is required}"
: "${SUPABASE_TEST_SERVICE_ROLE_KEY:?SUPABASE_TEST_SERVICE_ROLE_KEY is required}"
case "$SUPABASE_TEST_URL" in
  http://127.0.0.1:*|http://localhost:*) ;;
  *) echo "upload-media: SUPABASE_TEST_URL must be loopback" >&2; exit 1 ;;
esac

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

# png <file> <width> <height> <hex colour>: a solid synthetic image (sharp is an app dependency).
png() {
  node -e '
    const [file, width, height, colour] = process.argv.slice(1);
    require("sharp")({ create: { width: Number(width), height: Number(height), channels: 4, background: colour } }).png().toFile(file)
      .catch((error) => { console.error(error); process.exit(1); });
  ' "$1" "$2" "$3" "$4"
}

# upload <bucket> <object path> <file> <content type>
upload() {
  local status
  status="$(curl -sS -o "$work/response.txt" -w '%{http_code}' -X POST \
    "$SUPABASE_TEST_URL/storage/v1/object/$1/$2" \
    -H "Authorization: Bearer $SUPABASE_TEST_SERVICE_ROLE_KEY" \
    -H "apikey: $SUPABASE_TEST_SERVICE_ROLE_KEY" \
    -H "Content-Type: $4" \
    -H "x-upsert: true" \
    --data-binary "@$3")"
  if [ "$status" -lt 200 ] || [ "$status" -ge 300 ]; then
    echo "upload-media: $1/$2 failed with HTTP $status: $(head -c 300 "$work/response.txt")" >&2
    exit 1
  fi
  echo "upload-media: $1/$2"
}

# Alpha's seeded club logo (supabase/seed.sql: media asset 44444444-…441, 64x64 PNG, site_branding.club_logo_path).
png "$work/alpha-logo.png" 64 64 "#111111"
upload onzio-media "11111111-1111-4111-8111-111111111111/branding/44444444-4444-4444-8444-444444444441.png" "$work/alpha-logo.png" image/png

# Synthetic Rose City media (tests/browser/e2e-seed/rose-city.sql media_assets; sizes must match its width/height).
rose="e2e0c000-0000-4000-8000-000000000001"
while read -r suffix surface width height colour; do
  id="e2e0c000-0000-4000-8000-000000000$suffix"
  png "$work/$id.png" "$width" "$height" "$colour" < /dev/null
  upload onzio-media "$rose/$surface/$id.png" "$work/$id.png" image/png < /dev/null
done <<'MEDIA'
101 homepage 1200 800 #7a1f2b
102 homepage 1200 800 #1f4e7a
103 homepage 1200 800 #2b7a1f
104 homepage 1200 800 #7a6a1f
105 homepage 1200 800 #4b1f7a
106 homepage 1200 800 #1f7a6e
107 homepage 1200 800 #7a3d1f
108 homepage 800 800 #c8102e
109 homepage 1000 600 #141414
110 homepage 600 600 #d4af37
111 shop 1200 800 #3a5f3a
112 branding 512 512 #c8102e
MEDIA
