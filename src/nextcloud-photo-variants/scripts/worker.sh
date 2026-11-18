#!/bin/sh
set -eu
cd /var/www/html
while :; do
    nice -n 15 php occ background-job:worker --interval=0 --stop_after=20 'OCA\PhotoVariants\BackgroundJob\RepairCaptureDate' || true
    nice -n 15 php occ photo-variants:detect "${PHOTO_VARIANTS_USER:-ejangi}" --limit=10 || true
    sleep 30 &
    wait $!
done
