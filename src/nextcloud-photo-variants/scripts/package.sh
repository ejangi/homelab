#!/usr/bin/env bash
set -euo pipefail
app_root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
destination=${1:-"$app_root/artifacts/photo_variants-0.2.3.tar.gz"}
mkdir -p -- "$(dirname -- "$destination")"
tar -czf "$destination" --transform='s,^,photo_variants/,' -C "$app_root" \
  appinfo lib js README.md LICENSE
printf '%s\n' "$destination"
