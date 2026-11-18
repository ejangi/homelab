FROM nextcloud:35.0.3-apache
# Match the existing host file owner without changing the external files.
RUN groupmod -g 1000 www-data && usermod -u 1000 -g 1000 www-data
# Shared by Memories metadata/video support and Recognize's CPU classifiers.
RUN apt-get update \
    && apt-get install -y --no-install-recommends ffmpeg libimage-exiftool-perl libgomp1 \
    && rm -rf /var/lib/apt/lists/*

# Separate low-priority, CPU-bounded entry point for on-demand video playback.
COPY --chmod=755 transcode-ffmpeg.sh /usr/local/bin/memories-ffmpeg
