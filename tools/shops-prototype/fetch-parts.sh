#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# Runs on the build host: fetches a country's Geofabrik sub-region
# extracts at most 3 at a time (Geofabrik serves about 1 MB/s a
# connection, 2026-12-03), checks each one's MD5, and merges them with
# osmium into OUT (the file run-on-host.sh then reads instead of fetching
# the country's own extract). Meant to run under nohup; it logs to
# OUT.log and writes OUT.done or OUT.failed at the end.
#
#   fetch-parts.sh <image> <out .osm.pbf> <geofabrik path>...
set -uo pipefail
image=$1 out=$2
shift 2
dir=$(dirname "$out")/parts
mkdir -p "$dir"
rm -f "$out.done" "$out.failed"
exec >>"$out.log" 2>&1
fetch() {
  local path=$1 file
  file="$dir/$(basename "$path")-latest.osm.pbf"
  want=$(curl -sSfL "https://download.geofabrik.de/$path-latest.osm.pbf.md5" | cut -d' ' -f1) || return 1
  if [ ! -s "$file" ] || [ "$(md5sum "$file" | cut -d' ' -f1)" != "$want" ]; then
    nice -n 10 curl -sSfL -o "$file" "https://download.geofabrik.de/$path-latest.osm.pbf" || return 1
    [ "$(md5sum "$file" | cut -d' ' -f1)" = "$want" ] || { echo "md5 mismatch: $path"; return 1; }
  fi
  echo "fetched $path $(stat -c %s "$file")"
}
export -f fetch
export dir
if printf '%s\n' "$@" | xargs -P 3 -I{} bash -c 'fetch "$@"' _ {}; then
  cd "$(dirname "$out")" || exit 1
  parts=(parts/*-latest.osm.pbf)
  [ "${#parts[@]}" -eq "$#" ] && [ -s "${parts[0]}" ] || { echo "expected $# parts"; touch "$out.failed"; exit 1; }
  # The parts go only once the merged file is at least as big as the largest.
  largest=$(stat -c %s "${parts[@]}" | sort -n | tail -1)
  docker run --rm --cpus 8 --user "$(id -u):$(id -g)" -v "$PWD:/w" -w /w "$image" \
    nice -n 10 osmium merge --overwrite -o "$(basename "$out")" "${parts[@]}" \
    && [ "$(stat -c %s "$out")" -ge "$largest" ] \
    && rm -rf "$dir" && touch "$out.done" && echo merged && exit 0
fi
touch "$out.failed"
