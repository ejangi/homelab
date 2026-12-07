# Memories and Recognize

Installed on 15 November 2026: Memories 11.1.4 and Recognize 13.2.0 on
Nextcloud 35.0.3. Both apps are enabled for existing accounts.

Open Memories at `https://${N8N_HOST}/cloud/apps/memories/`
with Tailscale connected and sign in as `ejangi`. The timeline is configured
to `/Photos`, including the existing Photo Variants samples. People uses
Recognize's local face detection and clustering; no external AI service is used.

## Services and configuration

The existing web and cron images include FFmpeg, FFprobe, Perl and system
ExifTool. Memories uses **its own bundled ExifTool 13.59 through system Perl**
(`memories.exiftool_no_local=true`), rather than the system ExifTool 13.25.
Memories requires an exact bundled version; pointing its `memories.exiftool`
setting at `/usr/bin/exiftool` fails its version check.

`nextcloud-redis` is an ephemeral Redis 8.2 cache in the existing Compose
environment, shared by web and cron for distributed caching and file locks.
It exposes no host port and has no persistence. Photo files remain in the
existing Nextcloud storage; indexes and face data use the existing Postgres
database and its backup. Redis is not a source of photo or face data backups.

Memories auto-indexing is restricted to `/Photos` with `memories.index.mode=3`.
This keeps document-folder images out of its index. The `ejangi` timeline path
is also `/Photos`; other users choose their timeline on first use.
Recognize's crawler has its own scope: enabling faces schedules existing
eligible images across supported mounts, not just the Memories timeline.
Recognize supports `.noimage` / `.nomedia` exclusion files. None were added
to the operator's documents or external iCloud Drive during installation.

Face recognition and image object tagging are enabled. Landmark, audio and
video classification retain their disabled defaults. Models and the app's Node.js
runtime live in the shared persistent `custom_apps/recognize` directory, so
the web and cron services see the same files. The native CPU TensorFlow backend
was verified; WASM fallback and GPU mode are not enabled.

The initial-load CPU setting is **8**, with `nice` priority **15** and default
single-classifier concurrency. This is an app setting rather than a container
CPU quota. The RX 7900 XT is not passed into the containers. Recognize's
documented GPU path uses NVIDIA/CUDA; AMD offload has not been configured.
Memories video transcoding is enabled on demand with a separate low-priority
FFmpeg wrapper; all its processes share four allowed logical CPUs. It does not
use or reserve the Radeon GPU.

## Video thumbnails

Nextcloud's built-in `OC\Preview\Movie` provider is enabled, with
`preview_ffmpeg_path=/usr/bin/ffmpeg` and
`preview_ffprobe_path=/usr/bin/ffprobe`. Existing image/HEIC providers are
preserved. FFmpeg was already installed, but the Movie provider was missing
from the explicit provider list, which prevented video thumbnails.
No additional app or GPU configuration is needed for these previews.

```sh
bash scripts/enable-nextcloud-video-previews.sh
```

The photo-app installer also applies this setting. Thumbnails are generated
on demand and cached; reload the gallery after enabling the provider. Verified
against imported MOV, MP4 and AVI videos, including a recent high-resolution
MOV: all returned valid JPEG previews through Nextcloud's preview service.
This enables still thumbnails; Memories' optional video playback transcoder
remains separately configured.

See [Nextcloud preview configuration](https://docs.nextcloud.com/server/stable/admin_manual/configuration_files/previews_configuration.html).

## Reinstall and operate

```sh
bash scripts/install-nextcloud-photo-apps.sh
```

The script builds both existing Nextcloud images, starts the shared cache,
installs missing apps without forcing incompatible releases, applies the
above configuration, enables face recognition and object tagging, installs
Camera RAW Previews, and configures Places and software video transcoding. It downloads models if
they are missing. Re-running restores this documented configuration; it does
not upgrade existing app versions or import any iCloud Photos files.

For a smaller ongoing allocation, run the installer with
`RECOGNIZE_CPU_CORES=2`, or change the CPU setting in Administration settings
→ Recognize. The web container may briefly restart when its image changes.

The existing cron service handles subsequent indexing and recognition. A
bounded manual Memories index can be run with:

```sh
docker compose exec -T -u www-data nextcloud php occ memories:index \
  --user=ejangi --path='/Photos/Photo Variants Prototype'
```

After a Recognize update, use `occ recognize:download-models` if its models
need refreshing. Avoid re-downloading while classifiers are running, because
that command replaces the models directory.

## Verification and current limits

All four sample images indexed successfully into two date groups. Memories'
timeline and Recognize-backed People controller both returned HTTP 200 under
the `ejangi` session. The native face model processed all four samples and
detected two faces; those detections were persisted. Clustering correctly
reported too few detections to create a person group (the default minimum
dataset is 120). No grouping thresholds were lowered for the demo.
The authenticated Memories page also loaded through the existing Caddy URL.
Redis write/read, recent cron execution, media tools in both containers and
re-running the installer were checked successfully. The admin account still
uses Memories' first-use folder selection; `ejangi` already has `/Photos` set.

The [Photo Variants app](nextcloud-photo-variants.md) controls web Photos,
scoped native iOS Media searches, and authenticated Memories media queries.
Version 0.3.0 prefers verified edits and exposes the preserved originals through
web download controls. Memories' separate filename RAW stacking is disabled
for ejangi so only verified RAW relationships are stacked. Recognize continues
to index each physical file; this does not merge people identities across edits.

To disable the apps, use `occ app:disable memories` and/or
`occ app:disable recognize`. This preserves files and app data. Keep Redis
running while Nextcloud's cache/locking configuration points to it.

Upstream: [Memories configuration](https://memories.gallery/config/) and
[Recognize administration](https://docs.nextcloud.com/server/stable/admin_manual/ai/app_recognize.html).

## People merge diagnosis (16 November 2026)

The Photos 8.0.0 People merge UI performs individual Recognize DAV `MOVE`
requests, with concurrency five. It is not a persistent background merge job.
Its `FaceContent.handleMerge` passes a file-ID list to `moveFilesToFace`; that
store action chooses one matching detection per file before entering its
semaphore. If multiple detections from the source person share a photo, it can
schedule the same detection twice while leaving another detection unprocessed.
`Promise.all` rejects on the first error while already queued moves continue;
this explains error toasts appearing alongside successful moves.

Read-only investigation found 499 face-move requests covering 469 distinct
detections. All 26 HTTP 404 responses referred to detections that also had a
successful move. The database confirmed all 469 distinct requested detections
in the destination cluster, with 30 still in the source. All 30 remaining
faces share their photo with an already moved detection. The merge was partial;
waiting for a background worker will not finish it. Photo files are unchanged:
Recognize's `FaceRoot.moveInto` updates the detection's cluster membership.
No additional merges or membership changes were made during this diagnosis.

The requests ran from 19:32:59 to 19:34:16 Australia/Brisbane. After they ended,
web/database container load was low and subsequent Recognize listing requests
returned HTTP 207. A separate read-only measurement of People counts and cover
metadata traversed 109 groups and 7,904 detections in 5.4 seconds. Recognize
computes `nbItems` by enumerating each group's files, so the listing itself
also has a noticeable cost; this measurement excludes browser thumbnail loads.

Repair should move each distinct face-detection ID exactly once, await the
complete batch, expose progress, and verify that the source is empty before
removing it. Retrying the existing merge UI can repeat the same defect for
photos with multiple detections. The remaining detections should be reviewed
or moved using their actual detection IDs before declaring this merge complete.

## Places, object tags, video playback and RAW previews

Configured on 16 November 2026:

- **Places:** imported the checksum-verified `geo-20260902` planet dataset
  into the existing Postgres database using native geometry support. No PostGIS
  extension or separate database service is needed. There are 704,928 boundary
  geometries; the initial recalculation processed 16,163 GPS-bearing files.
  A Brisbane coordinate lookup returned five enclosing administrative areas.
- **Object tagging:** `imagenet.enabled=true` through Recognize's settings
  service, which schedules a fresh image crawl. CPU remains eight threads,
  nice 15, native TensorFlow, single classifier concurrency. Existing face
  memberships are unaffected. New tags accumulate during background processing;
  the model and tag-assignment pipeline were checked on real library images.
- **Video:** Memories' internal go-vod is enabled for on-demand playback.
  `memories.vod.ffmpeg=/usr/local/bin/memories-ffmpeg` uses the checked-in
  `src/nextcloud/transcode-ffmpeg.sh` wrapper, installed in both existing images.
  It runs at nice 15 and constrains all transcodes to the first four CPUs in
  their allowed CPU list. Web PHP processes are not constrained. VA-API/NVENC
  are disabled; the Radeon remains available to the desktop and games.
  The file-reading bridge is limited to two workers (this is not a limit on
  simultaneous video streams). Generated keyframe cache persists under
  `data/.memories-video-cache`; disposable segments remain under `/tmp/go-vod`.
- **Camera RAW Previews:** version 1.3.0 installed and enabled. Actual NEF and
  CR2 files returned valid 256-pixel JPEG previews with unchanged SHA-256
  checksums. The app first extracts embedded previews and includes its own
  fallback renderer; no additional RAW decoder package was needed.

`memories.vod.nc_url=http://localhost` is intentional: Caddy strips `/cloud`
before forwarding to Apache. Inside the web container the API is at
`/index.php/apps/memories/...`, while the public `/cloud/...` URL is unchanged.
Using the external Tailscale URL for internal transcoder callbacks timed out.
The transcoder listens only on `127.0.0.1:47788`, with normal Memories service
credentials protecting file reads. A real recent iPhone video was successfully
transcoded to a valid H.264/AAC MP4; transcoder health also passed.

After building/recreating the existing Nextcloud images, these settings can be
reapplied without re-downloading the Places dataset or resetting recognition:

```sh
bash scripts/configure-nextcloud-photo-features.sh
```

The main photo-app installer calls this helper. It preserves an existing
Places dataset; use Memories' `memories:places-setup --recalculate` explicitly
if existing files later need their location associations rebuilt. New uploads
are handled by Memories indexing. No People merge repair has been applied.

## Storage outage

See [17 November storage incident](nextcloud-storage-incident-2026-11-17.md)
for the NVMe/controller failure behind the Apache 403 outage and the stopped
photo services.

## Duplicate Finder and iPhone uploads

Duplicate Finder **1.10.18** was installed on 17 November 2026. Its upload-event
detection is enabled, with mounted/external files ignored so it does not pull
the external iCloud Drive mount into this photo experiment. Both
`/Photos/iCloud Photos` and `/.iCloud Photos Hidden` are protected Origin Folders
for `ejangi`. `/Photos` itself remains unprotected so incoming copies can be
reviewed separately. Origin protection is scoped to Duplicate Finder's deletion
interface; it does not change Nextcloud Files permissions or backups.

Reapply the configuration without changing photos:

```sh
bash scripts/configure-nextcloud-duplicate-finder.sh ejangi
```

The initial index is limited to the local Photos folder and runs at low CPU
priority. Scanning records metadata and hashes; it does not alter photo bytes,
capture dates, names, or variant associations:

```sh
docker compose exec -T -u www-data nextcloud nice -n 15 php occ \
  duplicates:find-all --user=ejangi --path=Photos
```

The app uses file size to select SHA-256 candidates. Unique-size files can have
no indexed hash; they are still recorded so a later same-size upload can trigger
comparison. Detection is after upload and synchronous with file events, not an
upload blocker. Cleanup is manual; no automatic deletion or quota was enabled.
Files differing through edits, transcoding or metadata are not exact duplicates
and remain unresolved. Photo Variants' existing original/edit associations are
unchanged. A successful test therefore permits another observed short trial,
not a claim that continuous uploads cannot fill the disk.

Integration checks use random disposable files in a hidden temporary folder.
They exercise renamed-copy detection without a manual scan, reject same-size
different content, check protected deletion with both path forms and a node-ID
lookup, and remove one synthetic duplicate while retaining its source. They
clean up their fixtures through Nextcloud. Test-only trash/index entries may
remain until normal cleanup; user photos are never deletion targets.

```sh
python3 scripts/test-nextcloud-duplicate-finder.py
# After the initial scan, also compare with the private iPhone test report:
python3 scripts/test-nextcloud-duplicate-finder.py \
  --report ~/.local/state/nextcloud-photo-upload-test/report.json
```

See [iPhone upload observation](icloud-photos-download.md#observing-iphone-auto-upload-duplicates)
for taking a fresh baseline before the next short trial. The paused global
Nextcloud cron and completed iCloud import/download workers are not resumed by
this setup. Live upload-event detection works without cron; periodic recovery
scans and index/trash cleanup wait until cron is deliberately resumed.

Installation verification: the scoped scan processed 30,411 files in about five
minutes. Against the private iPhone trial report, all **56/56** exact uploaded
copies were indexed with their imported counterparts marked protected in the
review data; the remaining 43 uploads were checked without assuming uniqueness.
Fresh-upload and same-size different-content fixtures passed; three protected
deletion attempts were blocked and synthetic duplicate removal retained its
source. A post-test observer comparison confirmed the original 99 uploads were
unchanged, with no updates, renames or removals of baseline library files.

The second trial baseline is in
`~/.local/state/nextcloud-photo-upload-test-duplicatefinder/`. Read its results:

```sh
python3 scripts/observe-nextcloud-photo-uploads.py report \
  --state ~/.local/state/nextcloud-photo-upload-test-duplicatefinder
```

Second trial result (17 November, around 18:43–18:46 Brisbane): 12 completed
files / 34,321,814 bytes, all exact copies of imported files and all correctly
indexed by Duplicate Finder. No existing baseline files changed or disappeared.
There were also 66 HTTP 423 responses across 23 destination paths; 11 of those
destinations later returned 201. Thirteen PUTs returned 400 with Nextcloud
reporting expected nonzero lengths but zero bytes read/written. These are failed
or overlapping upload attempts, not duplicate-rejection responses. No Duplicate
Finder errors were recorded in this window. A subsequent cached read/hash and
index-lookup check for the 12 completed files took 0.039 seconds; that is not a
measurement of the earlier HTTP request latency and does not establish whether
event-based detection contributed to lock duration. An observed on/off test of
filesystem events would be needed to isolate that contribution. No locks were
cleared and no detection settings were changed during this diagnosis.

### Bulk cleanup of protected exact duplicates

Run a read-only inventory first:

```sh
python3 scripts/cleanup-nextcloud-duplicates.py
```

Review the private JSONL report printed by the command, then execute cleanup:

```sh
python3 scripts/cleanup-nextcloud-duplicates.py --apply
```

The command snapshots unacknowledged content-hash groups before processing to
avoid pagination changes during deletion. It requires an owned local protected
copy, an owned local deletable unprotected copy, different current node IDs,
equal current sizes, and freshly computed SHA-256 hashes matching the group.
It uses Duplicate Finder's deletion service, preserving its origin-folder and
last-copy checks. Groups with only protected copies are left unacknowledged.
Shares, external storage, stale entries and failed checks are skipped. Errors
produce exit status 2; successful deletions remain recorded even if later ones
fail. Re-running inventories the remaining groups.

Reports under `~/.local/state/nextcloud-duplicate-cleanup/` contain private paths,
IDs, hashes, sizes, deletion intentions and completed deletions. The wrapper
prevents overlapping invocations on this host. Dry runs never delete files;
`--apply` inventories and verifies again rather than trusting an older report.
Run while uploads and library moves are idle: this is a sequential cleanup,
not an atomic transaction across both files and concurrent clients. No schedule
is installed. Deleted items follow Nextcloud's normal deletion/trash behavior;
reported bytes describe removed copies, not guaranteed immediate disk recovery.

### Repairing iOS upload timestamps

The Nextcloud iOS client sends Apple Photos' `modificationDate` (or upload time)
as `X-OC-Mtime`, which can put older photos at the top of the iOS Media tab and
Files views sorted by modified time even when `creation_time` and EXIF capture
dates are accurate. In addition, iOS compatibility re-exports of `.mov` videos
can overwrite QuickTime `CreateDate` with the export time and strip
`Keys:CreationDate`, causing Memories to place older videos at the top of the
timeline.

To audit and repair direct media uploads under `/Photos` (non-recursive, leaving
`/Photos/iCloud Photos` untouched):

```sh
# Dry run first:
python3 scripts/fix-nextcloud-ios-photo-timestamps.py

# Apply repairs while uploads are idle:
python3 scripts/fix-nextcloud-ios-photo-timestamps.py --apply
```

The script validates each file's `oc_filecache_extended.creation_time` against
its `YY-MM-DD HH-MM-SS` filename (when present), aligns `mtime` via Nextcloud's
Files API (`File::touch`), rewrites `Keys:CreationDate` and QuickTime
`CreateDate`/`ModifyDate` atoms via `exiftool` for affected `.mov` files,
rescans those videos in Nextcloud, and forces a per-file `occ memories:index`.
Private JSONL audit logs are written under
`~/.local/state/nextcloud-ios-timestamp-fix/`. On 6 December 2026, a full pass
repaired 5,101 JPEG `mtime`s and 27 `.mov` QuickTime timestamps with zero
errors; a follow-up dry run reported zero remaining candidates.

### Deduplicating iOS re-exported copies

Duplicate Finder only matches exact byte-for-byte SHA-256 duplicates. When the
Nextcloud iOS client uploads converted or re-encoded versions of photos already
imported into `/Photos/iCloud Photos` (for example HEIC-to-JPEG conversions,
recompressed JPEGs/PNGs, RAW previews, or compatibility/Slo-Mo `.mov` exports),
those copies differ in file size and remain directly in `/Photos`.

To audit and remove verified iOS re-exports directly under `/Photos`
(non-recursive, always retaining `/Photos/iCloud Photos` untouched):

```sh
# Read-only dry run first:
python3 scripts/dedupe-nextcloud-ios-reexports.py

# Remove qualifying copies through Nextcloud (moves to Trash) while uploads are idle:
python3 scripts/dedupe-nextcloud-ios-reexports.py --apply
```

The script never deletes files inside `/Photos/iCloud Photos`, files
participating in `oc_photo_variants_pairs`, non-media files, post-snapshot
captures, or any image whose target resolution exceeds the retained archive
copy. Every candidate is verified against an owned local visible file in
`/Photos/iCloud Photos` via one of:

- `exact_sha256`: live equal size and SHA-256 hash (catches previously
  acknowledged exact duplicates as well).
- `visual_verified_time`: live 64-bit `dHash` (recomputed from Nextcloud
  previews when `etag` changed) within Hamming distance `<= 6`, capture
  timestamp within `±10s` (or exact timezone offset), aspect ratio within `3%`,
  no conflicting camera numbers, and equal-or-higher keeper resolution.
- `raw_preview_verified`: JPEG preview/thumbnail matching a `.CR2`/`.NEF`/`.DNG`
  keeper by camera number, `±10s` timestamp, and `dHash <= 12`.
- `visual_verified_num_relaxed_time`: panorama/shifted-EXIF image matching by
  camera number, `±120s` timestamp, `dHash <= 4`, and aspect ratio within `3%`.
- `video_verified_time_dur`, `video_verified_frame_dhash`, and
  `live_video_verified`: `.mov` exports verified by timestamp + duration,
  timestamp + camera number + resolution + first-frame `dHash <= 6` (for Slo-Mo
  videos), or Live Photo companion still timestamp + `ffprobe` duration.

Private JSONL audit logs are written under
`~/.local/state/nextcloud-ios-reexport-dedupe/`. On 6 December 2026, two
`--apply` passes removed 5,667 verified iOS re-exports (18.65 GB, plus 28
Live Photo companion `.mov` files cleared alongside their deleted stills; the
second pass picked up the 28 transiently locked Live Photo stills), leaving
110 direct files in `/Photos` (5.86 GB: 35 post-snapshot captures, 48
different crops/edits, 16 unmatched videos, 9 unmatched images, 1 flat-frame
image, and `Readme.md`). A follow-up dry run confirmed 0 remaining eligible
duplicates with 0 errors and all 30,307 files in `/Photos/iCloud Photos`
untouched.
