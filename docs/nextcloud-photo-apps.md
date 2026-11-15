# Memories and Recognize

Installed on 15 November 2026: Memories 11.1.4 and Recognize 13.2.0 on
Nextcloud 35.0.3. Both apps are enabled for existing accounts.

Open [Memories](https://something.something.ts.net/cloud/apps/memories/)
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

Only face recognition is enabled. Object, landmark, audio and video
classification retain their disabled defaults. Models and the app's Node.js
runtime live in the shared persistent `custom_apps/recognize` directory, so
the web and cron services see the same files. The native CPU TensorFlow backend
was verified; WASM fallback and GPU mode are not enabled.

The initial-load CPU setting is **8**, with `nice` priority **15** and default
single-classifier concurrency. This is an app setting rather than a container
CPU quota. The RX 7900 XT is not passed into the containers. Recognize's
documented GPU path uses NVIDIA/CUDA; AMD offload has not been configured.
Memories video transcoding remains disabled by default.

## Reinstall and operate

```sh
bash scripts/install-nextcloud-photo-apps.sh
```

The script builds both existing Nextcloud images, starts the shared cache,
installs missing apps without forcing incompatible releases, applies the
above configuration, and enables face recognition. It downloads models if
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

The [Photo Variants prototype](nextcloud-photo-variants.md) still controls
web Photos and scoped native iOS Media searches. **Memories has its own
timeline/People APIs and currently displays both original and edited files.**
The preference filter has not been integrated into Memories. No library
import, file deletion, password change or GPU setup was performed here.

To disable the apps, use `occ app:disable memories` and/or
`occ app:disable recognize`. This preserves files and app data. Keep Redis
running while Nextcloud's cache/locking configuration points to it.

Upstream: [Memories configuration](https://memories.gallery/config/) and
[Recognize administration](https://docs.nextcloud.com/server/stable/admin_manual/ai/app_recognize.html).
