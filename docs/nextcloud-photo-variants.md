# Nextcloud Photo Variants prototype

[Memories and Recognize](nextcloud-photo-apps.md) are also installed. Their
separate timeline and People APIs do not yet use this app's preference filter.

The standalone app source is [src/nextcloud-photo-variants](../src/nextcloud-photo-variants/README.md).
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
No full-library import or iCloud deletion was performed.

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
counterpart is unavailable. File events and a pre-search reconciliation keep
the prototype's small index current. See the app README for protocol details
and the linear per-request reconciliation cost.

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
The final scope map contains only ejangi's sample folder. The four ejangi files
were rechecked for ownership, original capture dates and unchanged checksums.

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
