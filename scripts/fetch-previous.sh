#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# Downloads the published release from the Pages site into <dir>, for the
# change guard and the golden shares (design §11.2 step 4), and checks it
# as Il Conto would: every pack's size and SHA-256 against index.json, and
# index.json's signature against minisign.pub. Nothing published yet (the
# first run): an empty <dir>. A release that doesn't verify stops the run.
#
#   scripts/fetch-previous.sh <site URL> <dir>
set -euo pipefail

site=${1%/}
dir=$2
root=$(cd "$(dirname "$0")/.." && pwd)
ua="ilconto-merchants/0.1 (Il Conto merchant packs builder)"
rm -rf "$dir"
mkdir -p "$dir/merchants"
if [[ -z "$site" ]] || ! curl -fsS -A "$ua" -o "$dir/index.json" "$site/index.json"; then
  echo "no published release at ${site:-(no MERCHANTS_SITE_URL)}: building as a first release" >&2
  rm -f "$dir/index.json"
  exit 0
fi
curl -fsS -A "$ua" -o "$dir/index.json.minisig" "$site/index.json.minisig"
curl -fsS -A "$ua" -o "$dir/report.json" "$site/report.json" || rm -f "$dir/report.json"
for path in $(node -e 'for (const p of JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).packs) if (/^merchants\/[a-z]{2}\.json$/.test(p.path)) console.log(p.path)' "$dir/index.json"); do
  curl -fsS -A "$ua" -o "$dir/$path" "$site/$path"
done
node "$root/src/main.ts" verify "$dir" "$root/minisign.pub"
