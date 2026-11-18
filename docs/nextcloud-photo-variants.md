# Nextcloud Photo Variants prototype

[Memories and Recognize](nextcloud-photo-apps.md) are installed. Version 0.4.0
adds visual variant suggestions, confirmation, and a stack browser to the
authenticated Photos and Memories viewers. See [review and stack viewer](#variant-review-and-stack-viewer-040).

The standalone app source is [src/nextcloud-photo-variants](../src/nextcloud-photo-variants/README.md).

## Upload date preservation (0.4.1)

The iPhone supplied original creation timestamps on the test uploads, but core
Photos fell back to newer modification dates when DateTimeOriginal and a
recognised filename date were absent. Eleven old photos consequently had
17 November 2026 indexed as their capture date.

The app now applies the phone's explicit creation timestamp to core date
metadata when valid EXIF DateTimeOriginal is absent. Live and background metadata
refreshes retain this behavior. Source-proven imported dates still take priority.
A queued job verifies byte-identical matches against preserved-date files in
the same owner's permitted home-storage photo roots, inheriting a source date
only when matching sources agree. These hash checks happen outside uploads.
Modification times are aligned too, without changing image bytes. The existing
bounded variants worker drains only these date jobs before each detection batch;
global cron and import workers remain paused.

All **111** test uploads were repaired: **68** used verified imported dates and
**43** used the phone's original creation timestamp. After repair, core capture
years were 2001 (2 files), 2002 (89), 2003 (8), and 2012 (12), with **zero** dated
today. Every file's SHA-256 and creation timestamp was unchanged. Private
before/after snapshots are in
`~/.local/state/nextcloud-photo-upload-test-duplicatefinder/date-repair-*.json`.

Validation includes real authenticated DAV uploads with X-OC-CTime and X-OC-Mtime,
immediate creation-date fallback, queued exact-copy source-date priority,
live/background metadata refresh, repeated-repair idempotency, and original-byte
checks. The generated admin fixtures and their temporary scopes were removed.
`capture-date.test.php`, `date-upload-fixture.php` and `date-upload-check.php`
contain the reusable checks. Memories reindexed all 111 via ordinary touch
events; one file retains a 2016 embedded CreateDate through Memories' independent
EXIF rules, while its core/iOS date is correctly 2002. No Memories source was
patched to alter that separate precedence rule.

The iOS Media cache may retain the previous ordering until refreshed. Date repair
changes modification timestamps/etags and date metadata, not file bytes, names,
creation timestamps, upload history, or variant membership.
That directory can become its own repository; it has its own build lockfile,
license, tests, documentation, and release packaging. No repository has been
created or published on GitHub yet.

The app uses the existing Nextcloud 35 / Photos 8 installation, the existing
Postgres database, and the existing Compose web and cron services. It changes
neither the Nextcloud nor Photos source. A database migration creates the
`oc_photo_variants_pairs` table when the app is enabled.

## Build and install

From the project root:

```sh
bash scripts/install-nextcloud-photo-variants.sh
```

The installer builds and tests the frontend, packages the runtime app, extracts
it into `/var/www/html/custom_apps/photo_variants` in the existing persistent
Nextcloud directory, and enables it with `occ`. The web and cron containers
already share that directory. Reinstall after editing the source. PHP syntax
checks run before enabling; failed checks must be fixed before use.
The installer runs normal Nextcloud app upgrades and restarts the web container
after deployment so its PHP cache cannot mix old and new app classes. The
restart briefly interrupts web access; the existing cron service reads the
same deployed app directory.

The normal database backup includes app associations. Nextcloud file backups
must also include the original/edited images; associations alone are not a
photo backup.

HEIC thumbnails also require the existing HEIC preview provider. On this
installation, ImageMagick already supported HEIC but the provider was not
enabled. It was enabled with:

```sh
bash scripts/enable-nextcloud-heic-previews.sh
```

The script preserves an explicitly configured provider list, or starts with
Nextcloud 35's default list, then adds `OC\Preview\HEIC`. This is an instance
setting, separate from Photo Variants. Before the prototype the provider setting
was absent. To restore that exact prior state on this installation:

```sh
docker compose exec -T -u www-data nextcloud php occ config:system:delete enabledPreviewProviders
```

Do not use that rollback command on an instance with a pre-existing custom
provider list; restore its previous list instead.

## Private sample and checks

Two original/edited candidates were fetched read-only from the existing rclone
iCloud Photos remote. After the operator reported that the displayed sample
did not look like a matching pair, all four files were visually inspected.
The HEIC pair shows the same room capture with a perspective adjustment; the
PNG/JPEG pair shows a screenshot and its crop. Their iCloud capture/added
timestamps also match within each pair. These are two distinct subjects, each
with two variations; the previous web gallery hid both originals and showed
only the two different subjects. The original demo was unsuitable for side-by-side
inspection. No assertion of photo identity should be based only on filenames.

These are unmodified originals, not ProRAW/DNG test files. The pure filename
tests also cover a synthetic DNG/JPEG candidate; candidate matching is now
read-only. `photo-variants:pair` requires explicit paths and the checksums of
the reviewed files before writing an association.

The private download directory is `/mnt/storage/photo-variants-private`, outside
this repository. Its `verified-pairs.json` records exact file hashes and iCloud
source metadata. It and image previews must never enter the public repository.

The operator's samples are owned by **ejangi**, in:

```text
Photos/Photo Variants Prototype/
  01 - Room photo/Room-photo-original.HEIC
  01 - Room photo/Room-photo-edited.heic
  02 - Cropped screenshot/Worksheet-original.PNG
  02 - Cropped screenshot/Worksheet-edited.jpg
```

Each folder contains one complete pair for comparison in the iPhone app's
Files view. Web Photos prefers the edited renditions. Version 0.2.2 also
filters native iPhone Media search responses for this account and folder.
The iPhone's existing local cache may still show originals; see the cache
limitation below.
No passwords or login tokens were changed. The ejangi ownership and preference
rules were checked inside Nextcloud, not by signing into the operator's phone.
The sample setup did not import or delete an iCloud library. The later full
import and association rollout are recorded below.

`scripts/provision-nextcloud-photo-variants-demo.php` copies checksum-verified
samples from the original admin test folder through Nextcloud's Files API,
preserves existing destination files, and validates the owner and resolver.
It preserves each pair's iCloud capture timestamp as both the Nextcloud
`photos-original_date_time` metadata and the file modification time. Both
renditions get the same capture date; photo bytes and embedded EXIF remain
unchanged. This prevents samples imported together from being mistaken for a
burst solely because they have nearly identical upload times.
Run it inside the existing container as www-data, passing the destination user
and a private manifest path. The admin test folder remains for automated smoke
tests; its associations are removed after development so only ejangi's two
review pairs are active.

Run the checks with:

```sh
PHOTO_VARIANTS_SAMPLE_DIR=/mnt/storage/photo-variants-private \
  bash scripts/test-nextcloud-photo-variants.sh
```

The script requires the private `verified-pairs.json` and checks its hashes.
It loads local credentials from `.env` into the process environment;
it never embeds them in source or command arguments. It uploads/replaces only
the dedicated sample files. It checks DAV opt-in, unpaired files, pagination,
byte-for-byte downloads, fallback/recovery for empty and moved counterparts,
and the actual Photos page with a fresh headless browser session. It checks
script ordering, first-request property registration, the gallery store,
rendered tiles, previews, and app disable/re-enable behaviour. The fallback
checks temporarily modify an edited sample and restore it in `finally` blocks.
The app toggle is also restored to enabled in a `finally` block.
The mobile tests temporarily add the admin sample folder to the mobile scope
map, then restore the previous map. They exercise the native iOS query format,
XML limits, header pagination, old unfiltered pagination tokens, ancestor
searches, valid pairs outside the configured scope, normal Files
requests/downloads, and fallback for empty, moved and deleted edits.

The browser runner defaults to the locally installed Brave executable. Set
`CHROMIUM_PATH` to a compatible Chromium executable elsewhere. The browser
session is temporary; it does not use the operator's browser profile.

All of these checks passed on 15 November 2026 with Nextcloud 35.0.3 and
Photos 8.0.0. The app was left enabled. The build dependency audit also reported
zero known vulnerabilities after pinning the transitive minimatch dependency
to its patched release; only the small DAV-registration bundle is deployed.

## Native iPhone Media prototype

Mobile filtering is enabled only for `ejangi` and `Photos/Photo Variants Prototype`:

```sh
docker compose exec -T -u www-data nextcloud php occ config:app:set \
  photo_variants ios_media_scopes \
  --value='{"ejangi":["Photos/Photo Variants Prototype"]}'
```

Authenticated native Media-shaped queries inside that folder or an ancestor
are rewritten. The physical iPhone was observed using an ancestor scope,
which bypassed version 0.2.1's narrower matcher. Version 0.2.2 accepts that
request while excluding only valid paired originals inside the configured
folder. Pairs elsewhere, other users, other clients, Files listings, and
downloads remain unchanged. Indexed metadata excludes superseded originals
before pagination. The original becomes eligible again if its edited
counterpart is unavailable. File events update affected associations; a 15-minute background job
reconciles external changes. Requests reconcile the full index only after
a scope policy change. See the app README for protocol details.

The iOS 35.2.2 client has a shared Files/Media database. Existing originals may
remain in that local database despite the filtered search, and opening their
folder in Files can repopulate it. To inspect a fresh filtered Media view, use
**Settings → Advanced → Clear cache**, then reopen Media with the prototype
folder selected. This clears local cached listings/downloaded copies, not the
server photos. Do not use Reset Application for this test. Simply changing
the Media folder does not clear the shared database. A client-side change or
a distinct preferred-only media source is needed to eliminate that limitation.

The server protocol was tested against the released 35.2.2 request format;
the operator's physical iPhone UI was not automated.
Version 0.2.2 passed the combined PHP, web-browser and native-protocol regression
suite, including XML/header pagination and empty/moved/deleted edit recovery.
The initial scope map contained only ejangi's sample folder; the current
map also includes the imported iCloud library. The four ejangi files
were rechecked for ownership, original capture dates and unchanged checksums.

## Imported library associations and original downloads

Version 0.3.0 linked **3,629** imported original/edit pairs for `ejangi`, including
**65** with CR2 or NEF originals. All were proved with Apple's explicit
`CPLAsset.masterRef` relationship; 7,258 imported file hashes were rechecked.
No edited source links were unresolved and no filename-only matches were made.
All original bytes and capture timestamps are preserved. Unpaired originals,
including RAW files without an edited rendition, remain visible.

The operator's iOS scope map now includes `Photos/Photo Variants Prototype`
and `Photos/iCloud Photos`. The iPhone's shared local-cache limitation above
still applies. Clear its cache before inspecting a fresh Media listing.
Memories' filename-only RAW stacking is disabled for `ejangi`; verified RAW
associations still populate its native RAW download menu.

Open a preferred rendition in web Photos or Memories to see **Download
original**, labelled with its format. True RAW formats explicitly say RAW.
Authenticated downloads recheck ownership and the live association, stream the
original bytes, and use attachment headers. Files still provides direct access.

The source export and manifest generation helpers are deployment tools:

```sh
docker compose exec -T icloud-photos-download python3 < scripts/export-icloud-photo-relationships.py
python3 scripts/plan-icloud-photo-variants.py
docker compose exec -T -u www-data icloud-photos-import php /var/www/html/occ \
  photo-variants:import-manifest ejangi /archive/state/bulk-pairs.json 'Photos/iCloud Photos'
```

The final command is a dry run; add `--apply` only to apply a verified manifest.
Private `state/source-relationships.json` and `state/bulk-pairs.json` live under
`/mnt/storage/icloud-photos-download`, outside this repository. The exporter
consumes rclone diagnostics in a pipe and discards raw HTTP data without storing
or printing it; only asset/master IDs and source dates are persisted. Do not
redirect raw rclone HTTP diagnostics into logs: they contain credentials and
signed media URLs. Source listings are read-only. Re-run these helpers after
future import batches to generate new associations; the app never accesses
Apple credentials itself.

Memories 11.1.x requires a private, request-scoped `TimelineQuery` connection
adapter because there is no public timeline query event. No Memories/core source
or shared database service is replaced. Other Memories versions fail open;
revalidate before upgrades. `memories_enabled=no` disables this integration.
See the standalone README for compatibility and rollback details.

Validation covers real Photos rendering, native iOS SEARCH pagination and old
cache-token isolation, missing/empty/moved/deleted counterparts, actual Memories
aggregate/detail/limit queries, download authentication and SHA-256, and both
web viewers. Smoke fixtures use admin's test Photos folders; temporary RAW
copies and test associations are removed after validation. No personal images
or import manifests are in the app package.

## Imported capture timestamps

Version 0.2.3 adds source-date preservation for the
[iCloud download/import](icloud-photos-download.md). Imported files carry
`photo-variants-capture-time`; the app restores Photos' date field from that
marker after live and background metadata extraction. Unmarked files retain
normal date extraction. No image bytes change. Disabling the app also disables
this protection on future metadata refreshes.

## Roll back

```sh
docker compose exec -T -u www-data nextcloud php occ app:disable photo_variants
```

Fully reload Photos. Both versions display normally again. The app does not
remove files or its association table on disable.

## Before a public release

Keep personal samples and deployment credentials out of the future repository
and release archive. The runtime archive deliberately includes only appinfo,
PHP, built JavaScript, README, and license. Extract the source directory as a
new repository, then establish the GitHub repository name, contributor identity,
release automation, and wider compatibility tests.

The supported prototype surfaces are the authenticated web Photos timeline
and scoped native iOS Media search responses, subject to the cache limit above. Album
membership/cover substitution, favourites propagation, shared/public albums,
folder views, other mobile clients, video variants, stable Apple-ID manifest import,
and an original/edited switch remain separate work. See the app README for
the precise matching and fallback rules.

## People scrolling freeze (0.3.1)

The reported `VirtualScrolling.vue` / `reading 'key'` failure was reproduced
using the actual installed Photos/Vue components with synthetic duplicate
photo IDs. Duplicates occur when several detections within one person share
one photo; Photos' virtual renderer assigns conflicting DOM keys to them.
After the exception, even later UI updates can fail until the page is reloaded.

Photo Variants 0.3.1 deduplicates only the layout input before Photos tiles its
rows. Recognition memberships, face detections, files, and the underlying
source lists remain unchanged. The adapter is restricted to Photos 8.0.0 and
loads through ordinary Nextcloud initial state. Core/Photos files are unchanged.
This is separate from the incomplete People merge described in
[nextcloud-photo-apps.md](nextcloud-photo-apps.md).

The browser regression fixture used 400 source entries containing 25 duplicate
photo IDs. With the adapter, it rendered 375 layout entries, preserved all 400
source entries, and completed five scroll-down/select/return-to-top cycles
with no exceptions, no duplicate visible IDs, retained selection, and tiles
still present. Fully reload an existing Photos tab to load the updated
bootstrap and recover any previously damaged Vue rendering state.

## Repeated move errors (0.3.2)

A reported `No face detection found ... in face ...` was traced to a previously
successful move: the server had already placed the detection in its destination,
but Photos retained the old selection flag. `FaceContent.handleMove` closes the
move dialog without clearing selected photos that disappeared from the source
list. The next move therefore includes an invisible, already-moved photo.

Version 0.3.2 watches the source file list to remove hidden selections and
checks source membership immediately before dispatching a move. It clears
completed items even when another item in the batch fails, preserving the
still-valid selections. No live user memberships were changed during testing.
An isolated browser fixture using the actual Photos move handler/mixin
confirmed both the original failure pattern and the corrected request lists.
This repairs selection state; the proposed atomic merge endpoint remains
separate work. Fully reload open Photos tabs to load this adapter.
# Variant review and stack viewer (0.4.0)

Open **Photo variants** from Nextcloud's app menu, or visit
`/cloud/apps/photo_variants/`. Review suggested matches side by side, enlarge
images, select the version to display, and choose **Link as variants**,
**Different photos** or **Skip**. Filters expose skipped, rejected and confirmed
decisions. Nothing is deleted by these actions.

In web Photos or Memories, open a confirmed stacked photo and select
**View variants · N**. Browse and download all members, change the displayed
version, or unlink a non-displayed member. To unlink the displayed member,
choose another displayed version first. Refresh the surrounding gallery after
changing its cover. Both files remain in Files after unlinking. The custom
viewer is available through Safari on iPhone, but not in the native iOS viewer.

Detection uses a PHP/GD dHash implementation through existing Nextcloud previews,
not an AI model. It suggests visually close images with corroborating capture
time or proportions. It does not guarantee detection of substantial edits and
does not replace Duplicate Finder's exact-content duplicate review.

The existing Compose environment now contains `nextcloud-variants`, sharing the
Nextcloud image/storage and limited to two CPUs / 1 GiB, at nice 15. It processes
bounded batches every 30 seconds. It starts independently of the paused global
cron, Recognize and import workers; no GPU is used. Standard Nextcloud cron also
registers a timed detector for portable deployments; per-user locks prevent
simultaneous processing. To pause just variant detection here:

```sh
docker compose stop nextcloud-variants
```

`ejangi`'s explicitly permitted photo root is now `Photos`, allowing confirmed
relationships between incoming uploads and the iCloud import beneath it.
Existing source-proven associations still require their original same-folder
policy. Cross-folder user-confirmed associations work in web Photos, Memories
and opted-in iOS Media filtering, with all member files remaining accessible.

Initial seeding used the 43 unresolved uploads plus candidate imported resources
selected by capture time, generating 39 pending relationships before full
indexing. These are proposals, not confirmed matches. No real-library suggestion
was automatically accepted. Initial indexing continues in the background.

The standalone app source, worker and migrations remain together under
`src/nextcloud-photo-variants/`, ready for a future separate repository. See its
[README](../src/nextcloud-photo-variants/README.md) for algorithm details and
limitations. The deployment notes above describe the earlier integrations.

## 0.4.0 validation

Verified against the running Nextcloud 35.0.3 / Photos 8.0.0 / Memories 11.1.4
installation with PostgreSQL. Tests cover visual recompression matches,
blank/unrelated-frame rejection, owner isolation, stale reviews and stack
revisions, cross-folder confirmation, changing the cover, unlinking and exact
file-byte preservation. Authenticated browser checks exercised skip/restore,
reject/restore, confirmation, downloads, CSRF and anonymous denial, and a
390-pixel mobile layout. Both real web viewers opened the new stack panel and
retained the underlying photo after closing it. Temporary admin fixtures and
preferences were cleaned up afterward.

The real `ejangi` library retained all 3,631 existing associations, with zero
automatically user-confirmed pairs. An observer comparison reported no existing
file updates, renames or deletions. The 12 uploads from the preceding trial
remained unchanged. Background detection had reached 397 indexed images and
65 pending relationships during validation; these counts continue increasing.

Reusable checks are in the app's `tests/` directory:

- `visual.test.php`: fingerprint behavior using generated images.
- `variants-integration.php`: disposable backend fixture and mutation checks.
- `variants-ui-integration.mjs`: complete authenticated review workflow.
- `viewer-variants-integration.mjs`: Photos and Memories stack controls.
- `cleanup-review-fixtures.php`: remove only this suite's disposable fixtures
  and restore the temporary admin preference changes.

The browser checks use the existing local admin credential via environment
variables, never a committed credential. Keep their fixture manifest private.
The pre-upgrade database dump and app-code archive are in the existing private
`backups/` directory on the system drive. Nextcloud's upgrade also reported an
unrelated unexpected index on `oc_sharing_share_recipients`; no sharing-schema
changes were made as part of this work. Maintenance mode is off.
