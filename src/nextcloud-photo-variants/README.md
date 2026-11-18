# Photo Variants

A standalone Nextcloud app prototype that prefers an edited image over its
unmodified original in Photos, Memories, and opted-in iOS Media searches.
Verified originals remain downloadable from the web viewers. No Photos source patch,
file renaming, image conversion, or duplicate gallery directory is required.

Version **0.4.0** adds a **Photo variants** review page and **View variants**
controls inside both web viewers. Suggestions never hide or delete files.
Confirm a relationship, choose the displayed version, inspect all members,
change that preference, or unlink an incorrectly associated member. Every file
remains available for download. The native Nextcloud iOS app does not render
these custom controls; use the web interface (including Safari on iPhone).

Version **0.4.2** gives the review page and variant dialogs a consistent dark
palette with contrasting controls and text. File sizes use adaptive decimal
units (B, KB, MB, GB, TB), with the exact byte count available as a tooltip.

Version **0.4.1** preserves dates for uploads supplying a DAV creation timestamp.
The live/background metadata listener uses that timestamp when a valid EXIF
DateTimeOriginal is absent. A queued, bounded background job also looks for
same-size files with preserved import dates, verifies both SHA-256 hashes, and
uses the imported date only when matching copies agree on one date. Hashing is
never added to the upload request. Existing preserved import dates remain
authoritative. External mounts and files outside opted-in photo roots are skipped.
The repair aligns modification time with the chosen date without changing image
bytes, so galleries using the modification-time fallback also retain the date.
Ambiguous byte matches fall back to the ordinary EXIF/creation-date policy.

The standalone app uses Nextcloud's standard queued-job runner. The supplied
Docker worker drains only `RepairCaptureDate` jobs (at most 20 seconds per turn)
before processing a visual-detection batch, without resuming unrelated cron jobs.
Existing uploads can be inspected or repaired by explicit file IDs:

```sh
php occ photo-variants:repair-dates USER --file-id=123 --file-id=456
php occ photo-variants:repair-dates USER --file-id=123 --file-id=456 --apply
```

Date repair changes file modification timestamps/etags and indexed date metadata;
it does not alter file contents, names, creation timestamps or upload history.
Memories has its own additional embedded-date rules; its EXIF CreateDate can
still take precedence over the modification-time fallback.

### Detection and review

The detector uses a 64-bit grayscale difference hash (dHash), the same approach
as Dupli's default detector, implemented with PHP GD and Nextcloud previews.
It is not an AI model or byte-duplicate detector. There are no Python packages,
model downloads, GPU requirements, or separate database credentials. Supported
RAW/HEIC previews are supplied by the installation's existing preview providers.
The implementation is independent; it does not import Dupli's scanner or UI.

Hashes are cached by user/file ID and etag in Nextcloud-managed tables. A changed
file is reprocessed. Candidates require visual distance <=6 bits and capture
times within three seconds, or <=2 bits with proportions within about 3%.
Flat fingerprints are excluded. At most five best candidates are generated per
new fingerprint. These thresholds are heuristics, not probabilities or proof
of shared capture identity; crops, rotations and substantial edits can be missed,
and separate similar shots can match. Known source-identity associations continue
to work independently. Unsupported previews are recorded as unavailable rather
than inventing a match. This first release scans still images, not video content.

The review page provides previews, enlarged inspection, dimensions when known,
format, size, capture date and folder. Confirm, reject or skip suggestions;
skipped/rejected decisions can be reopened. Decisions are retained for the same
file etags. A confirmed stack can contain multiple originals/edits and has one
displayed member. SHA-256 is checked when changing a stack to bind its membership
to the current file contents; it does not establish visual identity. Stale
reviews and concurrent stack revisions are rejected. Changing a gallery cover
requires refreshing an already open gallery to update its existing thumbnails.

Mutations require an authenticated owner, CSRF protection, and both files inside
that user's explicitly configured `ios_media_scopes` photo roots on home storage.
User-confirmed relationships may cross folders within those roots; legacy import
associations retain their same-folder rules. No sharing permissions are expanded.
Stack mutations are serialized per user and stored transactionally as a star
around the chosen cover. Unlinking clears the hidden marker and retains the file.

With normal Nextcloud cron, the timed detection job processes bounded batches.
For deployments deliberately pausing global cron, run a separate worker using
`scripts/worker.sh` (as the Nextcloud web user); it processes ten files per batch,
at nice 15, with a 30-second interval. Never run detection inside upload requests.
Both modes use a per-user lock so they cannot process a batch simultaneously.

```sh
php occ photo-variants:detect USER --limit=10
# Optional initial seed, using IDs resolved through Nextcloud (not filenames):
php occ photo-variants:detect USER --limit=10 --file-id=123 --file-id=456
```

The initial full index can take time. New uploads are processed before older
unindexed files. Candidates appear as both sides become indexed. No edits or
deletions happen during indexing. The review page shows progress and unavailable
preview counts. Repeated full-library scans read the file cache, and only new or
changed image files generate fingerprints.

Test target: Nextcloud 35, Photos 8.0.0, and Memories 11.1.4. This is a prototype, not a complete
Apple Photos migration or an implementation of Apple's editing engine.

## Install

Requires PHP 8.3+ and Node.js 22+ for building. The running Nextcloud app does
not need Node.js or any external service. Nextcloud manages its database table
through the app migration using the instance's existing database connection.

```sh
npm ci
npm run build
npm test
php tests/matcher.test.php
bash scripts/package.sh
```

Extract the resulting archive into Nextcloud's `custom_apps` directory. Enable
it with `php occ app:enable photo_variants`, as the web-server user. Install the
same app directory on every web and cron container. No changes to Nextcloud
or Photos source files are needed.
On upgrades, run `php occ upgrade` after installing the new code. Version 0.2.2
registers indexed metadata; 0.3.0 upgrades associations for source evidence and
multiple original formats.

## Associate a sample

Put complete image files into a folder already included in Photos' media
sources. rclone-style names are supported:

```text
IMG_1234.HEIC
IMG_1234-edited.jpg
```

Preview associations before indexing:

```sh
php occ photo-variants:scan USER 'Photos/Sample'
```

The command only lists candidates. It cannot create associations. It scans
only that directory, not descendants, and accepts readable,
nonempty images owned by the named user. If more than one original or edit
shares a stem, it leaves them unassociated. Filenames are only an opt-in import
convention, not proof of Apple asset identity. Use a verified sample. The bulk importer below accepts preserved Apple asset
identities and checksums.

After comparing the actual images and source identity, explicitly associate
the reviewed files using their SHA-256 hashes:

```sh
php occ photo-variants:pair USER 'Photos/Sample/IMG_1234.HEIC' \
  'Photos/Sample/IMG_1234-edited.jpg' ORIGINAL_SHA256 EDITED_SHA256
```

The command verifies ownership, image types, directory, and both hashes before
changing an association. Hashes confirm that these are the reviewed files;
they do not prove that two images are the same capture. Arbitrary filenames
are accepted by this explicit command, so separately labelled originals and
edits can be paired without a filename heuristic.

Refresh Photos fully after indexing. Only the edited rendition should appear
for an indexed pair; unpaired originals remain visible. Both files remain
available through Files and ordinary WebDAV. `RAW` means a sensor-data format
such as DNG; an unmodified HEIC, JPEG, or PNG is an original, not necessarily RAW.

## How it works

On authenticated Photos pages, a `LoadSidebar` listener loads a small bootstrap
before `photos-main`. It uses `@nextcloud/files/dav` 4.1.1, matching the tested
Photos release, to register `nc:hidden` and an opt-in request property,
`nc:photo-variants-prefer-edited`. Both use Photos' existing XML namespace.

A `SabrePluginAddEvent` listener adds a DAV property handler. Only requests
containing the opt-in property are affected. For a stored association, the
handler checks that the edited image still exists, is readable, nonempty,
owned by the authenticated user, and in the original's directory, and that
Nextcloud has an available preview provider for it. It then
supplies `nc:hidden=true` for the original. Photos' existing store excludes
hidden records. Default Live Photo handling is preserved.

Associations use Nextcloud file IDs and a user ID, stored in
`photo_variants_pairs`. This avoids pairing by timestamp or pairing against
only the current page of results. The pair command is repeatable. The app
does not delete or overwrite either rendition.

## iOS Media searches

Enable this separately for explicit accounts and server folders:

```sh
php occ config:app:set photo_variants ios_media_scopes \
  --value='{"USER":["Photos/Sample"]}'
```

The JSON object is the complete account-to-folder map; preserve any existing
entries when changing it. An empty map disables mobile filtering. Folder
names are relative to the user's Files root. Configuring a whole-account root
is not accepted by this prototype. Select the sample folder in the iOS Media menu.

The DAV plugin recognises authenticated `Nextcloud-iOS/VERSION` SEARCH
requests with the native image/video and date-range filters. It rewrites only
searches inside a configured folder or an ancestor containing it, including
the user's Files root. The actual iOS 35.2.2 client was observed searching an
ancestor while displaying the sample. Only valid paired originals inside the
configured folders receive an exclusion flag; pairs outside those folders
remain fully visible even in a broader search. Ordinary Files PROPFIND/GET,
other clients, other accounts, unrelated folder scopes, and other search shapes
are unaffected. The user-agent check selects behaviour; normal Nextcloud
authentication and file permissions remain the access controls.

File events reconcile affected pairs and write the indexed
`photo-variants-superseded` flag (1 for superseded, 0 for visible).
The search excludes 1 while retaining 0 and absent values. This happens before both
SQL limits and DAV header pagination, rather than removing entries from an
already-paginated response. Continuation tokens from an earlier unfiltered
snapshot are ignored and each page is recomputed. File write/delete/move/touch
hooks refresh affected associations. A failed reconciliation leaves the search
unchanged so originals remain available. Edited-file bytes are never changed.

Nextcloud's metadata API can retain an old SQL index when a key is removed, so
fallback is represented by an explicit indexed 0 value. An integer is used
because the DAV backend's false boolean parameter does not bind correctly to
the Postgres index column. Missing, empty,
moved, unreadable, or unsupported edits therefore reveal their originals.
A background reconciliation runs every 15 minutes for external changes.

Eligible searches run a full reconciliation only when the configured scope
policy changes. Normal searches reuse the indexed flags. Response header
`X-Photo-Variants-Media` reports `applied`, `disabled`, `unmatched`, or
`unavailable` for diagnostics on authenticated iOS requests.

For a short investigation, set the `ios_media_diagnostics` app setting to a
positive request count. Eligible searches log only scope relationship flags,
requested property names, filter status, HTTP status, and result/original
counts. No paths, file names, photo contents, raw requests, or credentials are
logged. Each completed request decrements the counter; 0 disables it.

### iPhone cache limitation

Verified against the request format of iOS 35.2.2 and with real server HTTP
requests, not an automated iPhone UI. That app uses a shared local database
for Files and Media. Removing an item from a Media search does not necessarily
remove a previously cached record: the app checks that the file still exists,
and the preserved original correctly continues to exist.

For a fresh preview, use iOS **Settings → Advanced → Clear cache**, then return
to Media with the configured sample folder selected. This clears cached listings
and local downloaded copies; server files are unchanged. Browsing the originals
in Files can populate the shared database again and make them reappear in Media.
Changing the Media folder alone does not rebuild this database. Fully reliable
separation of these two native views requires client-side support or a separate
preferred-only media source; this server plugin does not claim to solve that
client-cache behaviour.

## Prototype boundaries

- The supported surfaces are the authenticated web timeline and the opted-in
  native Media search responses described above. Core Photos folder views,
  public shares, other mobile clients, and album membership replacement are
  not implemented. An album containing only an original is not automatically
  changed into an album containing its edit.
- The iPhone app does not execute the web bootstrap; mobile filtering uses
  the separate query hook. Its shared cache limitation is described above.
  See the [iOS 35.2.2 Media implementation](https://github.com/nextcloud/ios/blob/35.2.2/iOSClient/Media/NCMediaDataSource.swift).
- Favourites and metadata are not copied between renditions. A favourites
  filter may omit a pair if only the original is a favourite.
- No built-in iCloud access, credentials, Apple adjustment recipes, or
  original/edit preview switch is included. Verified video renditions can be paired.
- File IDs survive renames; moving a counterpart to another folder causes
  the original to remain visible. Missing or empty edited files, and edits
  with no available preview provider, also leave the original visible. A full
  page refresh is needed after these changes.
- Existing burst clustering can still group unrelated nearby captures.
- Matching HEIC support and preview providers must already be available.
- The app relies on the Photos 8 frontend's hidden-record filter and shared
  DAV registry. Revalidate against each Nextcloud/Photos major upgrade.
- No personal photos, download manifests, credentials, or local URLs belong
  in the app repository or release archives.

## Disable

```sh
php occ app:disable photo_variants
```

Fully reload Photos. The bootstrap and DAV handler stop loading; all files
return to their normal display behaviour. Disabling preserves associations
and photos. Keep a normal Nextcloud backup before upgrading or removing apps.

## Extracting into a repository

This directory is the future repository root: app metadata, PHP, frontend
source, lockfile, tests, documentation, license, and packaging are self-contained.
The parent project's installer and sample-data checks are deployment helpers.
Review identity/license details and compatibility before a public release.

## Imported capture dates

Version 0.2.3 adds a non-indexed, read-only integer metadata key
`photo-variants-capture-time`. A trusted local importer can set it to an
explicit source capture timestamp. After Nextcloud's ordinary live/background
metadata providers run, the app restores `photos-original_date_time` from
that marker. This prevents EXIF without timezone offsets, or EXIF that differs
from Apple Photos' date adjustments, from replacing an imported capture date.
Unmarked files retain normal Nextcloud behaviour. No image bytes are changed.
Disabling Photo Variants also disables this date-preservation hook. Memories'
separate date index is handled by the deployment importer, not this hook.

## Bulk associations and original downloads (0.3.0)

The app accepts a private version-1 JSON manifest with `user` and `pairs`.
Each pair contains `original_id`, `edited_id`, `original_sha256`,
`edited_sha256`, `source_master`, `source_asset`, and `evidence`.
Evidence is `cloudkit-masterRef` (Apple asset-to-master relationship) or
`shared-master-raw` (RAW and rendered resources of the same master). The
trusted manifest generator must verify source identity; hashes alone do not
prove that two captures are related. No filename-based automatic pairing occurs.

```sh
php occ photo-variants:import-manifest USER /private/manifest.json 'Photos/Import'
php occ photo-variants:import-manifest USER /private/manifest.json 'Photos/Import' --apply
php occ photo-variants:reconcile USER
```

Dry run is the default. Before applying anything, the command checks all
file hashes, current ownership, readability, nonempty files, and folder
boundaries. It rejects chains/cycles. Multiple original formats can point to
one preferred rendition; a source master can also have several distinct edits.
Associations retain source evidence, hashes, and file etags. Changed content
makes the original visible until its bytes can be verified again. Re-running
an import updates the same associations; it does not remove unrelated pairs.

Authenticated Photos and Memories viewers show **Download original (HEIC)**,
**Download original (JPEG)**, or **Download original RAW (NEF)**, as appropriate.
Buttons appear only for a verified available original of the current file.
Memories also receives verified RAW entries for its native RAW download menu.
Downloads stream unchanged bytes as attachments and recheck the signed-in
owner, file access, and current association. Originals remain in Files too.
Public links and other users' files are not exposed by these endpoints.

Memories has no public timeline-query extension hook. The app's global
middleware therefore wraps only the authenticated request's `TimelineQuery`
connection, using its exposed underlying database connection. It filters the
`m` media alias before SQL aggregation/limits, covering timelines, maps and
People queries using that query service. Direct original-file lookups and the
global database connection remain unchanged. This is a private compatibility
adapter, pinned to Memories 11.1.x; other versions fail open. Revalidate it
before upgrades. Set app setting `memories_enabled` to `no` to disable it.
Disabling the complete app restores the ordinary galleries.

Disable Memories' filename-based RAW stacking (`stackRawFiles=false`) when
using verified source associations, so unrelated files cannot be hidden by
its separate filename heuristic. Unpaired RAW files stay visible. Frontend
integration uses the current core Viewer component and Memories' exposed
PhotoSwipe current-slide data; unknown viewer structures omit the control.
Favourites, albums, edits and People identities are not merged or transferred
between files by this app.

## Photos scrolling compatibility (0.3.1)

Recognize can return multiple detections from the same photo within one person.
Photos 8.0.0 may retain duplicate file IDs from that response. Its virtual
scroller recycles DOM keys by file ID, so duplicated entries can throw
`Cannot read properties of undefined (reading 'key')` during scrolling and
leave the renderer unable to update tiles.

On authenticated Photos pages, a version-gated adapter normalizes duplicate
photo IDs in `TiledLayout` input before rows and recycling keys are computed.
It preserves the source Vuex lists, file objects, all face detections, and
memberships. This affects gallery presentation only; it does not repair the
separate People merge operation. Unique lists retain their original references.

The backend provides the installed Photos chunk name through Nextcloud initial
state. The bootstrap adapts Photos 8.0.0's shared layout component, including
already-created instances if loading races the initial route. No Photos files
are edited. Revalidate this private frontend contract on Photos upgrades;
unsupported versions leave the layout unchanged. Disabling Photo Variants
and reloading removes the adapter.

`tests/fixtures/people-scroll-repro.mjs` drives the installed Vue/scroller and
layout getter with synthetic duplicate photo IDs. It exercises repeated
scroll-down, select, return-to-top sequences and checks rendering, retained
selection, and unchanged source data. Start each comparison in a fresh page:
once Vue's renderer has thrown, its state can remain damaged until reload.

## People selection compatibility (0.3.2)

Photos 8.0.0's `FaceContent.handleMove` removes moved file IDs from the source
Vuex face list but leaves the selection flags set. A subsequent move can
include a previously moved, now-hidden photo and fail before its DAV request
with `No face detection found ... in face ...`.

On Photos pages, the compatibility adapter watches the current person's file
list and unchecks selected IDs that leave it. It also rechecks membership and
deduplicates the requested file IDs at the start of `handleMove`. Successful
parts of a failed batch are deselected as their source-list updates arrive;
remaining selected photos stay selected. No recognition records are changed
by the adapter itself, and it does not retry or redirect a move to another
person. Watchers are removed when the component is destroyed.

The browser fixture `tests/fixtures/people-selection-repro.mjs` uses the
installed Photos move handler and selection mixin with a synthetic store.
Before the fix, successive moves submitted `[A]`, then `[A,B]`; after the fix,
they submit `[A]`, then `[B]`, and leave no hidden selections. Unit tests also
cover partial completions, stale-only requests, duplicate IDs, mount cleanup
and unrelated components. Existing tabs need a full reload after deployment.
