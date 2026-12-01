#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# Moves the pin (ilconto-pin.json, ADR-0003) to an Il Conto commit on its
# main branch, then builds that commit's checker and matcher once, as
# scripts/ilconto-bin.sh does, and prints the binary's path.
#
#   scripts/pin-ilconto.sh            # main's newest commit
#   scripts/pin-ilconto.sh <commit>   # a commit main holds
#
# The commit is read from the Il Conto checkout at ILCONTO_REPO (default
# ../ilconto), which is only read. Then run the tests and a build
# (README, Running it) and commit ilconto-pin.json.
set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
pin=$root/ilconto-pin.json
repo=${ILCONTO_REPO:-$root/../ilconto}
want=${1:-main}

if ! commit=$(git -C "$repo" rev-parse --verify --quiet "$want^{commit}"); then
  echo "no commit $want in $repo: set ILCONTO_REPO to an Il Conto checkout that has it" >&2
  exit 2
fi
if ! git -C "$repo" merge-base --is-ancestor "$commit" main; then
  echo "$commit isn't on $repo's main: pin only what main holds" >&2
  exit 2
fi

node -e '
  const fs = require("fs");
  const [file, commit] = process.argv.slice(1);
  const pin = JSON.parse(fs.readFileSync(file, "utf8"));
  if (pin.commit === commit) console.error(`already pinned to ${commit}`);
  else console.error(`pin: ${pin.commit} -> ${commit}`);
  pin.commit = commit;
  fs.writeFileSync(`${file}.tmp`, `${JSON.stringify(pin, null, 2)}\n`);
  fs.renameSync(`${file}.tmp`, file);
' "$pin" "$commit"

# The pinned commit's own build, never a binary ILCONTO_BIN names.
ILCONTO_REPO=$repo exec env -u ILCONTO_BIN "$root/scripts/ilconto-bin.sh"
