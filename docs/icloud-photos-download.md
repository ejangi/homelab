# Resumable iCloud Photos download and Nextcloud import

The `photo-import` profile in the existing `compose.yml` runs two workers:
`icloud-photos-download` snapshots and downloads the library, and
`icloud-photos-import` imports completed files into Nextcloud as `ejangi`.
Both survive closing the terminal and restart with Docker after a reboot,
unless explicitly stopped. The underlying storage must be mounted first.

The snapshot contains **30,308 resources / 346,169,742,407 bytes** (about
346 GB decimal). This includes originals, available rendered edits, RAW
alternatives and Live Photo motion files exposed by rclone. It is a fixed
snapshot, not a continuous iCloud synchronisation job. New photos and later
edits need a subsequent inventory/catch-up step.

## Files and dates

Downloads, inventories, resource metadata, progress and import receipts live
under `/mnt/storage/icloud-photos-download`, outside git. Its root is private
(mode 0700). Local `.env` settings are `ICLOUD_PHOTOS_ARCHIVE_DIR`,
`ICLOUD_PHOTOS_REMOTE`, `RCLONE_CONFIG_DIR` and optional `ICLOUD_IMPORT_USER`
(default `ejangi`). Credentials stay in the existing rclone configuration;
they are mounted, not copied into the image or repository.

Visible photos are imported into:

```text
Photos/iCloud Photos/PrimarySync/All Photos/
```

Hidden photos are downloaded too, but imported outside the Photos timeline
into `.iCloud Photos Hidden/PrimarySync/Hidden/`, with a `.nomedia` marker.
Enable hidden-file display in Files to inspect that folder. The import's
`.iCloud Import` work folder is also hidden and excluded from media indexing.
Recently Deleted is excluded. Bursts are checked separately; in this snapshot
all their resources are already represented in All Photos. Named album
membership has not yet been exported; copying every album would duplicate media.

Original bytes and embedded metadata are unchanged. Capture times from iCloud
are retained in `state/plan.json`, down to milliseconds where supplied. Download
file mtimes preserve capture time, not download time. Nextcloud stores the
capture timestamp in mtime (whole seconds) and indexed
`photos-original_date_time` metadata. Photo Variants 0.2.3 also stores a
read-only `photo-variants-capture-time` marker and reapplies it after both
live and background metadata extraction, so EXIF refreshes do not replace
iCloud capture times. The importer moves a verified temporary
file into the gallery only after setting its timestamp.

Memories 11.1.4 has a separate date index that otherwise prefers embedded EXIF.
The importer indexes each file, then applies the iCloud capture timestamp to
that file's Memories epoch/day/date fields and cached `DateTimeEpoch`. It
retains the indexed capture timezone when present, otherwise uses
Australia/Brisbane. This does not rewrite image EXIF. Live Photo video parts
may be linked to the still image rather than get a separate timeline row.
Revalidate this small date-index adapter after upgrading Memories. A forced
Memories reindex can overwrite the import date override; the running
importer periodically reconciles overrides on unchanged imported files,
including after completion. Restarting it also reapplies the overrides.

## Resume and verification

```sh
bash scripts/icloud-photos-download.sh status
bash scripts/icloud-photos-download.sh pause
bash scripts/icloud-photos-download.sh resume
bash scripts/icloud-photos-download.sh logs
```

`pause` stops both workers. The importer finishes its current file and
releases its Nextcloud locks before stopping; allow up to three minutes for
a large file. Its service explicitly uses SIGTERM because the shared Apache
image defaults to SIGWINCH, which a PHP worker would otherwise ignore. `resume` starts both using their existing plan,
files and receipts; completed downloads are reused and completed imports are
not copied again. An interrupted individual file may restart from byte zero.
Downloads use rclone's atomic temporary-file handling, not `--inplace`.
Do not use `--ignore-existing`, which can accept a truncated file as complete.

Rclone retries transient failures. Its private detailed log is
`state/rclone.log`; worker errors are in `state/error.json` or
`state/import-error.json`. The status command reports completed file counts
and bytes without listing personal photo names. If Apple requires renewed
2FA, pause the workers, run `rclone config reconnect iclouddrive:` on the host,
then resume. Authentication can expire even while the files remain safely
resumable. Do not delete the plan/cache to resolve an authentication problem.

The importer uses Nextcloud's Files API, verifies the SHA-256 of each copied
file against the completed download, then records a receipt in
`state/imported.jsonl`. Existing different destination bytes, or a changed
previously imported file, cause a pause rather than an overwrite. Interrupted
imports recover through a private temporary file; a partial final receipt is
replayed safely on restart. No iCloud files are changed or deleted.

At download completion, file counts, sizes and capture timestamps are checked.
Import receipts include the file ID, path, SHA-256 and capture time. These are
local integrity checks; rclone's iCloud backend does not expose a source
checksum for an independent end-to-end cloud checksum comparison.

The archive is retained alongside the Nextcloud copies. The initial capacity
check budgets for both copies plus 50 GiB free, and the importer also checks
that reserve before copying each file. Do not remove the archive until import
verification and a separate Nextcloud file backup are complete. The existing
Postgres backup includes indexes and associations, not the photo bytes.

## Collisions and metadata variants

Rclone's cold listing returned repeated entries and repeated camera filenames.
The planner cross-checks listed paths against the pinned backend's cached
CloudKit resource IDs/keys and verifies sizes/dates before downloading. Exact
repeated resource/date entries are collapsed. Distinct camera files keep
rclone's identity suffixes; unknown name encoding or ambiguous resource names
fail safely instead of risking an overwrite.

Five paths represent the same underlying bytes with different iCloud capture
dates (eleven dated entries). These are retained as separate files with an
`-icloud-date-...` suffix, with every source date and identity in the manifest.
The source object bytes are the same; each local variant receives its own
recorded timestamp. This accounts for six additional files beyond the
30,301 unique main-library paths, plus one hidden file.

This import preserves original and edited files as separate resources. It
**does not yet create bulk Photo Variants associations**. The existing
prototype still covers only its reviewed sample pairs; imported originals
and edits can both appear until that integration is implemented. Memories'
separate variant-filter limitation also remains; see
[the photo apps guide](nextcloud-photo-apps.md).

## Implementation checks

```sh
python3 scripts/tests/test_icloud_photos_download.py
bash -n scripts/icloud-photos-download.sh
```

The tests cover camera-filename collisions, repeated page entries, refusing
ambiguous resources, rejecting incomplete files as completed downloads, and
capture timestamp verification. Live checks also verified 20 imported capture dates in both Nextcloud and
Memories, live/background metadata-refresh protection, five copied-file
SHA-256 hashes, and reuse of completed files after stopping and resuming.

Sources: [rclone iCloud backend](https://rclone.org/iclouddrive/),
[copy semantics](https://rclone.org/commands/rclone_copy/) and
[temporary-file behaviour](https://rclone.org/docs/#inplace).
