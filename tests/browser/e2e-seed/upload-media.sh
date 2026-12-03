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

# png <file> <width> <height> <hex colour>: a synthetic PNG of exactly width x height (sharp is an app dependency).
# Not one flat colour: the base colour with diagonal light stripes, a dark band, a ring and a lighter block, so artwork
# reads as content (the specs flag a region that is >98.5% one colour as blank) without any real imagery.
png() {
  node -e '
    const [file, w, h, colour] = process.argv.slice(1);
    const width = Number(w), height = Number(h), s = Math.min(width, height), step = Math.max(8, Math.round(s / 10));
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
      <defs><pattern id="p" width="${step}" height="${step}" patternUnits="userSpaceOnUse" patternTransform="rotate(35)">
        <rect width="${Math.round(step / 2)}" height="${step}" fill="#ffffff" fill-opacity="0.22"/></pattern></defs>
      <rect width="${width}" height="${height}" fill="${colour}"/>
      <rect width="${width}" height="${height}" fill="url(#p)"/>
      <rect y="${Math.round(height * 0.72)}" width="${width}" height="${Math.round(height * 0.12)}" fill="#000000" fill-opacity="0.35"/>
      <circle cx="${Math.round(width * 0.32)}" cy="${Math.round(height * 0.4)}" r="${Math.round(s * 0.22)}" fill="none" stroke="#ffffff" stroke-opacity="0.8" stroke-width="${Math.max(2, Math.round(s * 0.04))}"/>
      <rect x="${Math.round(width * 0.58)}" y="${Math.round(height * 0.18)}" width="${Math.round(width * 0.3)}" height="${Math.round(height * 0.36)}" fill="#ffffff" fill-opacity="0.55"/>
    </svg>`;
    require("sharp")(Buffer.from(svg)).resize(width, height, { fit: "fill" }).png().toFile(file)
      .then((info) => { if (info.width !== width || info.height !== height) throw new Error(`${file}: ${info.width}x${info.height}`); })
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

# Synthetic Rose City (e2e0c000-…) and Diverse City (e2e0d000-…) media (tests/browser/e2e-seed/rose-city.sql
# media_assets; club, surface and sizes must match its rows). Asset id = <club prefix>-0000-4000-8000-000000000<suffix>.
while read -r prefix suffix surface width height colour; do
  club="$prefix-0000-4000-8000-000000000001"
  id="$prefix-0000-4000-8000-000000000$suffix"
  png "$work/$id.png" "$width" "$height" "$colour" < /dev/null
  upload onzio-media "$club/$surface/$id.png" "$work/$id.png" image/png < /dev/null
done <<'MEDIA'
e2e0c000 101 homepage 1200 800 #7a1f2b
e2e0c000 102 homepage 1200 800 #1f4e7a
e2e0c000 103 homepage 1200 800 #2b7a1f
e2e0c000 104 homepage 1200 800 #7a6a1f
e2e0c000 105 homepage 1200 800 #4b1f7a
e2e0c000 106 homepage 1200 800 #1f7a6e
e2e0c000 107 homepage 1200 800 #7a3d1f
e2e0c000 108 homepage 800 800 #c8102e
e2e0c000 109 homepage 1000 600 #141414
e2e0c000 110 homepage 600 600 #d4af37
e2e0c000 111 shop 1200 800 #3a5f3a
e2e0c000 112 branding 512 512 #c8102e
e2e0c000 113 about 2436 1493 #f2f2f2
e2e0c000 114 about 991 1281 #2a2a2a
e2e0c000 115 shop 1000 1000 #b3122a
e2e0c000 116 shop 1000 1000 #1d1d1d
e2e0d000 101 shop 1000 1000 #1f4e9c
e2e0d000 102 shop 1000 1000 #16336b
e2e0d000 103 shop 1000 1000 #2a62c0
e2e0d000 104 shop 1000 1000 #0f2a5a
MEDIA
