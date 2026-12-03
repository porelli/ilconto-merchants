# SPDX-License-Identifier: AGPL-3.0-or-later
# Build tools for the shops prototype, never shipped: osmium-tool
# (GPL-3.0) and shapely (BSD-3-Clause).
FROM debian:trixie-slim
RUN apt-get update \
 && apt-get install -y --no-install-recommends osmium-tool python3 python3-shapely ca-certificates \
 && rm -rf /var/lib/apt/lists/*
