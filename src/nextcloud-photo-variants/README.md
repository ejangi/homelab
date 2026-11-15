# Photo Variants

A standalone Nextcloud app prototype that prefers an edited image over its
unmodified original in the existing Photos timeline and opted-in iOS Media
searches. No Photos source patch,
file renaming, image conversion, or duplicate gallery directory is required.

Test target: Nextcloud 35 and Photos 8.0.0. This is a prototype, not a complete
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
registers an indexed integer metadata key through a Nextcloud app migration.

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
convention, not proof of Apple asset identity. Use a verified sample; a future
manifest importer should preserve stable Apple asset identifiers.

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

Before each eligible search, the app reconciles its verified pairs and writes
the indexed `photo-variants-superseded` flag (1 for superseded, 0 for visible).
The search excludes 1 while retaining 0 and absent values. This happens before both
SQL limits and DAV header pagination, rather than removing entries from an
already-paginated response. Continuation tokens from an earlier unfiltered
snapshot are ignored and each page is recomputed. File write/delete/move hooks
also refresh affected scopes. A failed reconciliation leaves the search
unchanged so originals remain available. Edited-file bytes are never changed.

Nextcloud's metadata API can retain an old SQL index when a key is removed, so
fallback is represented by an explicit indexed 0 value. An integer is used
because the DAV backend's false boolean parameter does not bind correctly to
the Postgres index column. Missing, empty,
moved, unreadable, or unsupported edits therefore reveal their originals.
External changes are reconciled again before the next eligible search.

This implementation reconciles all pairs for the opted-in account on each
eligible request. It is intended for the small prototype scope; large-library
performance and cache optimisation remain release work. Response header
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
  native Media search responses described above. Folder views,
  public/shared albums, other mobile clients, and album membership replacement are
  not implemented. An album containing only an original is not automatically
  changed into an album containing its edit.
- The iPhone app does not execute the web bootstrap; mobile filtering uses
  the separate query hook. Its shared cache limitation is described above.
  See the [iOS 35.2.2 Media implementation](https://github.com/nextcloud/ios/blob/35.2.2/iOSClient/Media/NCMediaDataSource.swift).
- Favourites and metadata are not copied between renditions. A favourites
  filter may omit a pair if only the original is a favourite.
- No automatic rescans, iCloud access, credentials, Apple adjustment recipes,
  original/edit switch, or video variant pairing are included.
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
