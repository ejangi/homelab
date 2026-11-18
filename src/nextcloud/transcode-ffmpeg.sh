#!/bin/sh
set -eu
# All software transcodes share four allowed logical CPUs and yield to
# interactive desktop work. This does not constrain Nextcloud web requests.
cpus=$(awk '/Cpus_allowed_list/ {
    n=split($2, ranges, ","); count=0; result="";
    for (i=1; i<=n && count<4; i++) {
        split(ranges[i], ends, "-"); last=(ends[2]=="" ? ends[1] : ends[2]);
        for (cpu=ends[1]; cpu<=last && count<4; cpu++) {
            result=result (count ? "," : "") cpu; count++;
        }
    }
    print result;
}' /proc/self/status)
exec /usr/bin/nice -n 15 /usr/bin/taskset --cpu-list "$cpus" /usr/bin/ffmpeg "$@"
