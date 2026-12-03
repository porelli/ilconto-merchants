#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# One file to copy to the Il Conto server: the measurement script, the two
# lists its cleaning reads (CC0) and the prototype's shops files (ODbL).
#
#   tools/measure-shops/pack.sh [shops dir] [out file]
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
repo=$(cd "$here/../.." && pwd)
shops=${1:-$repo/out/shops-prototype/ca/shops}
out=${2:-$repo/out/measure-shops.tar.gz}
ls "$shops"/*.json >/dev/null
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
mkdir -p "$stage/measure-shops/lists" "$stage/measure-shops/shops"
cp "$here/measure_shops.py" "$here/README.md" "$stage/measure-shops/"
cp "$repo/lists/processors.json" "$repo/lists/countries.json" "$stage/measure-shops/lists/"
cp "$shops"/*.json "$stage/measure-shops/shops/"
cat > "$stage/measure-shops/shops/NOTICE" <<'EOF'
These files are OpenStreetMap data: © OpenStreetMap contributors,
available under the Open Database Licence 1.0,
https://opendatacommons.org/licenses/odbl/1-0/
(https://www.openstreetmap.org/copyright).
EOF
tar -C "$stage" -czf "$out" measure-shops
echo "$out"
