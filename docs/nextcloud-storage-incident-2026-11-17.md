# Nextcloud storage outage — 17 November 2026

All timestamps below are Australia/Brisbane.

## Findings

At approximately 07:01 the public `/cloud/` URL returned Apache HTTP 403:
“Server unable to read htaccess file, denying access to be safe”. Permissions
were readable (`.htaccess` mode 0644, owner 1000); an actual read failed with
`Input/output error` both inside Nextcloud and on the host storage filesystem.

The affected mount is `/mnt/storage`, ext4 on `/dev/nvme1n1p1`. `findmnt`
reported `rw,relatime,emergency_ro,shutdown`. The underlying 2 TB KINGSTON
SNV2S2000G controller `/sys/class/nvme/nvme1/state` reported `dead`, and its
namespace capacity `/sys/block/nvme1n1/size` was zero. These symptoms establish
a storage/controller outage; they do not by themselves establish permanent
media failure, or whether photo files have been damaged.

Kernel evidence:

- 16 November 19:56:38: NVMe read timeouts already occurring.
- 20:23:52: controller reset after another timeout.
- 22:32 and 23:36: further resets/timeouts, with temporary recovery.
- 17 November 04:06:51–04:08:52: read/write timeouts, reset attempt, blocked
  journal thread, then controller disabled.
- 04:09:59: reset failure, failed writes, aborted ext4 journal, superblock
  write error, and filesystem shutdown.

The evening timeouts may explain some previously observed intermittent
server delays. They do not explain the separately reproduced browser bugs.

## Containment

Stopped the existing Compose services `nextcloud`, `nextcloud-cron`,
`icloud-photos-import`, and `icloud-photos-download`. The cron container
needed its stop timeout; other services exited normally. Caddy and the shared
Postgres service remain running. No filesystem repair, controller reset,
forced read-write remount, or reboot has been attempted.

The OS, workspace, Docker volumes and database are on the separate system
NVMe/Btrfs filesystem. The fresh database backup uses the existing
`postgres_backup` service with label `nextcloud-storage-incident`, stored in
this repository's ignored `backups/` directory on that healthy disk. This is
a database backup, not a backup of the photo bytes.

Nextcloud files and the private iCloud archive are both on `/mnt/storage`;
they do not provide independent protection from failure of this drive. The
source iCloud library has not been deleted by this work.

## Recovery boundary

The NVMe device must become accessible again before filesystem integrity can
be assessed. A full machine shutdown/power cycle is an operator-coordinated
next step; a failed device may require hardware inspection/replacement.
Do not force a read-write remount or run a repairing filesystem checker on
the mounted filesystem. Once accessible, inspect device health and decide
whether imaging/backing up readable data should precede any filesystem repair.
Keep photo services stopped until the correct storage mount is verified.
A reboot may restart containers, so verify their state and storage health
before allowing application traffic or import jobs to resume.

Filtered kernel evidence was captured in `/tmp/nextcloud-storage-kernel.log`
on the system filesystem; temporary files may disappear at reboot. This
incident document retains the important diagnostic sequence.

## Saved evidence and backup

Completed and checked the custom-format database archive:
`backups/nextcloud-storage-incident_backup_20261116_210259.dump` (about 205 MiB).
`pg_restore --list` successfully read it and confirmed the file index, face
recognition tables and Photo Variants associations. The backup filename uses
UTC; it was taken at approximately 07:03 on 17 November Australia/Brisbane.
Filtered kernel messages are also saved on the healthy system filesystem as
`backups/nextcloud-storage-incident-kernel-20261117.log` (mode 0600).

## After restart — 07:11 on 17 November

The operator restarted the machine. Boot time was approximately 07:05:47.
The new boot enumerated only the system NVMe at PCI `0000:04:00.0`.
The former storage controller at `0000:05:00.0` is absent from PCI sysfs,
`/sys/class/nvme` contains only `nvme0`, and `lsblk` contains no Kingston/storage
device. `/mnt/storage` is an empty directory on the OS filesystem, not a
mounted data volume. Do not start the photo services against that directory.

All four previously stopped photo services remain stopped. The fresh boot
log has no recovery of the storage drive, so a filesystem check is not possible.
If this was an ordinary restart, the next operator action is a complete
shutdown and power removal before trying again. If a cold power cycle still
does not enumerate the SSD, inspect BIOS/UEFI detection and the drive's physical
connection before planning hardware replacement or data recovery. No writes,
repair commands, or configuration changes were made to the missing drive.

## After full power cycle — 07:18 on 17 November

The Kingston reappeared after full power removal. Device numbering changed:
Kingston is now `/dev/nvme0n1` (PCI `0000:05:00.0`), while Samsung/system is
`/dev/nvme1n1`. Identify the storage by model and filesystem UUID, not its
previous Linux device name. The storage UUID is
`e5bf2585-2983-4150-89ab-c4a42953ae19`.

The kernel enumerated its full 1.8 TiB namespace. Boot fsck recovered the ext4
journal and reported the filesystem clean at 07:15:23, followed by a normal
read-write mount at `/mnt/storage`. This is journal recovery/clean-state
checking, not a new forced full filesystem scan; the recorded last full check
remains 2 September. No manual repair was performed. `.htaccess` is readable.

SMART (firmware SBK00105) reported overall pass, critical warning 0,
media/data integrity errors 0, error-log entries 0, spare 100%, used 1%,
and temperature 40 C. The private full JSON report is stored on the system
disk at `backups/nextcloud-storage-smart-20261117.json`. Clean SMART does not
invalidate the controller timeouts/reset failures recorded before shutdown.

All 30,308 import receipts were readable. Seven sampled imported files across
HEIC, JPG, PNG, NEF, CR2, MOV and MP4 (about 36 MB total) matched their original
SHA-256 receipts. This sample does not establish whole-library integrity.

The web container is being restored first. Cron, the downloader and importer
remain deliberately stopped to avoid immediately resuming heavy workloads.

### Web service restored

Started only `nextcloud` after checking the correct storage UUID/model and
sample checksums. The public `/cloud/` URL followed its login redirect and
returned HTTP 200; `/cloud/status.php` reported installed, maintenance false,
and no database upgrade needed. `occ status` also passed. The application
could read ejangi's imported photo folder and all 3,631 stored variant
associations remained present and marked valid. No new NVMe timeout/reset or
ext4 I/O error was recorded during the immediate verification interval.

Cron (including classification/indexing), iCloud downloader and importer remain
stopped intentionally pending a decision on storage reliability and independent
file backups. This restores interactive access, not evidence that the SSD's
intermittent controller issue has been repaired. Do not describe the sample
checksum verification or clean SMART as a whole-drive integrity guarantee.

## Existing independent OBU backups

The operator confirmed that OBU already backs up both drives nightly to Onidel.
Read-only inspection of `/home/ejangi/Sites/obu` and its private local run records
confirmed encrypted, copy-only rclone backups, followed by one-way cryptcheck.
No rclone credentials were read, no backup configuration changed, and no live
copy/verification job was started during this inspection.

Configured sources are `primary=/home` and `secondary=/mnt/storage`.
The secondary filters exclude game libraries/trash/lost+found, not Nextcloud
or the iCloud archive (common disposable-cache filters still apply).
Per-source records are more useful than the aggregate systemd result: an error
on primary makes the whole unit fail even when secondary completes successfully.

- Secondary storage last completed copy and cryptcheck at **16 November
  04:41:52 Australia/Brisbane**.
- Primary's last recorded successful cryptcheck was **9 November 04:17:52**.
- The **17 November** secondary copy ended with return code 1 at **04:10:02**,
  with input/output errors matching the NVMe outage. It did not reach a successful
  cryptcheck. A failed run can still have uploaded files; it is not evidence that
  the existing remote copy is absent.
- The current iCloud import receipts were last modified at **16 November
  12:14:36**, after the most recent successful full secondary verification.
  Therefore complete off-site coverage of this newly imported library has not
  been established by the available OBU success records.

An independent off-site backup system is already in place; do not introduce a
second backup tool merely because the local archive shares a disk with Nextcloud.
The follow-up is to complete/verify recent photo additions through OBU and
investigate its per-source failures, while accounting for the recovered drive's
controller instability. The nightly OBU timer remains enabled and unchanged.

## Recurrence and SMART inspection — 18 November 2026

After two operator reboots, storage is accessible as `/dev/nvme1n1p1`.
Identify by serial, not NVMe numbering: KINGSTON SNV2S2000G,
serial 50026B778519EF54, firmware SBK00105.

`smartctl -x` at 19:58 AEST reports PASSED, critical warning 0,
41 C, 100% available spare, 1% used, 18,426 power-on hours,
47.4 TB read, 20.6 TB written, 23 unsafe shutdowns, zero media/data
integrity errors, zero error-log entries and zero temperature-warning time.
Reading the self-test log failed with Invalid Field in Command; no self-test
result was obtained and no test was started.

Kernel journal from boot -2 shows repeated READ, WRITE and FLUSH timeouts
on the storage controller (then nvme0), including 06:33, 07:25, 11:11,
14:02 and 15:52. A controller reset at 11:11 recovered queues; after the
15:52 reset, the filesystem journal thread was blocked in I/O for hundreds
of seconds. Apache subsequently exhausted workers waiting on storage.

Diagnosis: recurrent controller/I/O-path hangs are established; SMART does
not show worn-out flash or reported media errors. Evidence does not yet
distinguish drive electronics/firmware from PCIe slot, power management,
power delivery or a driver interaction. Current temperature does not prove
temperature at failure. Back up readable photo bytes to independent storage
before stress testing or firmware/hardware experiments. No firmware changes,
filesystem repairs or stress tests were performed during this inspection.
