#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# The shops prototype (Il Conto's design of 2026-12-03, part B) for one
# country, on a build host: fetch Geofabrik's extract, filter it with
# osmium, give each shop a city and write the B5.3 files, in a throwaway
# container (osmium-tool and shapely), niced and held to 8 cores. The
# files and report come back to out/shops-prototype/<cc>/ (git-ignored:
# OpenStreetMap data, ODbL-1.0). The extract and the image are deleted.
#
#   tools/shops-prototype/run-on-host.sh <ssh target> [ssh options...]
#
# Environment: SHOPS_COUNTRY (CA), SHOPS_REGION (Geofabrik path,
# north-america/canada), SHOPS_KEEP_EXTRACT=1 keeps the extract on the host.
# A country's extract can instead be fetched as its sub-regions, three at
# a time, by fetch-parts.sh on the host beforehand (under nohup); this
# script then finds the merged file in place and skips the download.
set -euo pipefail

target=${1:?usage: run-on-host.sh <ssh target> [ssh options...]}
shift
ssh_opts=("$@")
cc=${SHOPS_COUNTRY:-CA}
region=${SHOPS_REGION:-north-america/canada}
here=$(cd "$(dirname "$0")" && pwd)
repo=$(cd "$here/../.." && pwd)
remote=/var/tmp/shops-prototype
out="$repo/out/shops-prototype/$(echo "$cc" | tr 'A-Z' 'a-z')"
image=ilconto-shops-prototype

ssh "${ssh_opts[@]}" "$target" "mkdir -p $remote/extract $remote/code $remote/out"
scp -q "${ssh_opts[@]}" "$here/build.py" "$here/Dockerfile" "$repo/lists/nsi-paths.json" "$target:$remote/code/"

# shellcheck disable=SC2087 # expanded here on purpose
ssh "${ssh_opts[@]}" "$target" bash -s <<EOF
set -euo pipefail
cd $remote
pbf=extract/$(basename "$region")-latest.osm.pbf
if [ ! -s "\$pbf" ]; then
  nice -n 10 curl -sSfL -o "\$pbf" https://download.geofabrik.de/$region-latest.osm.pbf
  want=\$(curl -sSfL https://download.geofabrik.de/$region-latest.osm.pbf.md5 | cut -d' ' -f1)
  [ "\$(md5sum "\$pbf" | cut -d' ' -f1)" = "\$want" ] || { echo "md5 mismatch" >&2; exit 1; }
fi
docker build -q -t $image code >/dev/null
run() { docker run --rm --cpus 8 --user \$(id -u):\$(id -g) -v $remote:/w -w /w $image nice -n 10 "\$@"; }
extract_date=\$(run osmium fileinfo -g header.option.osmosis_replication_timestamp "\$pbf" | cut -c1-10)
# A merged extract (fetch-parts.sh) has no replication header: its newest object.
[ -n "\$extract_date" ] || extract_date=\$(run osmium fileinfo -e -g data.timestamp.last "\$pbf" | cut -c1-10)
run osmium tags-filter --overwrite -o extract/shops.osm.pbf "\$pbf" \
  nwr/shop nwr/amenity=restaurant,cafe,fast_food,fuel,bar,pub,pharmacy,ice_cream,marketplace,car_rental,cinema
run osmium tags-filter --overwrite -o extract/bounds.osm.pbf "\$pbf" r/boundary=administrative
run osmium export --overwrite -f geojsonseq --add-unique-id=type_id -o extract/shops.geojsonseq extract/shops.osm.pbf
run osmium export --overwrite -f geojsonseq --add-unique-id=type_id --geometry-types=polygon \
  -o extract/bounds.geojsonseq extract/bounds.osm.pbf
rm -rf out && mkdir out
run python3 code/build.py --country $cc --shops extract/shops.geojsonseq --bounds extract/bounds.geojsonseq \
  --kinds code/nsi-paths.json --extract-date "\$extract_date" --out out
ls -l "\$pbf" extract/shops.osm.pbf extract/bounds.osm.pbf
EOF

mkdir -p "$out"
rm -rf "$out/shops"
scp -q -r "${ssh_opts[@]}" "$target:$remote/out/*" "$out/"
if [ "${SHOPS_KEEP_EXTRACT:-0}" = 1 ]; then
  ssh "${ssh_opts[@]}" "$target" "rm -rf $remote/out $remote/code"
else
  ssh "${ssh_opts[@]}" "$target" "rm -rf $remote; docker image rm -f $image >/dev/null"
fi
echo "$out"
