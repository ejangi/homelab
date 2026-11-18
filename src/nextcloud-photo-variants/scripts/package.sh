#!/usr/bin/env bash
set -euo pipefail
app_root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
destination=${1:-"$app_root/artifacts/photo_variants-0.4.2.tar.gz"}
mkdir -p -- "$(dirname -- "$destination")"
tar -czf "$destination" --transform='s,^,photo_variants/,' -C "$app_root" \
  appinfo lib js css img templates scripts/worker.sh README.md LICENSE
printf '%s\n' "$destination"
