# Build with an empty context: docker build - < scripts/media.Dockerfile
FROM ubuntu:24.04
RUN apt-get update \
 && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends ffmpeg coreutils \
 && rm -rf /var/lib/apt/lists/*
USER 65534
