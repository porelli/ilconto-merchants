#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# Prints the path of the pinned Il Conto's `ilconto` binary (ADR-0003),
# building it first if it isn't cached.
#
#   scripts/ilconto-bin.sh            # prints the path
#
# In order:
# 1. ILCONTO_BIN, if set: that binary, as it is (CI's or a build host's own
#    build of the pinned commit). Its commit isn't checked: the caller
#    vouches for it.
# 2. .cache/ilconto/<commit>/ilconto, built before by this script.
# 3. Else it builds one: the pinned commit's tree, read from the Il Conto
#    checkout at ILCONTO_REPO (default ../ilconto) with `git archive` (the
#    checkout is only read: no worktree, no checkout, nothing written in it),
#    then `cargo build` of the server's command line with only the features
#    the checks need (ilconto-pin.json's `features`), CARGO_BUILD_JOBS jobs
#    (default 4), niced.
set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
pin=$root/ilconto-pin.json
commit=$(node -e 'process.stdout.write(JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).commit)' "$pin")
features=$(node -e 'process.stdout.write(JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).features)' "$pin")

if [[ -n "${ILCONTO_BIN:-}" ]]; then
  [[ -x "$ILCONTO_BIN" ]] || { echo "ILCONTO_BIN=$ILCONTO_BIN is not an executable" >&2; exit 2; }
  echo "$ILCONTO_BIN"
  exit 0
fi

cache=$root/.cache/ilconto
bin=$cache/$commit/ilconto
if [[ -x "$bin" ]]; then
  echo "$bin"
  exit 0
fi

repo=${ILCONTO_REPO:-$root/../ilconto}
if ! git -C "$repo" cat-file -e "$commit^{commit}" 2>/dev/null; then
  echo "Il Conto's commit $commit isn't in $repo: set ILCONTO_REPO to a checkout that has it, or ILCONTO_BIN to its binary" >&2
  exit 2
fi
src=$cache/$commit/src
if [[ ! -f "$src/Cargo.toml" ]]; then
  rm -rf "$src"
  mkdir -p "$src"
  git -C "$repo" archive --format=tar "$commit" | tar -x -C "$src"
fi
# The web UI isn't built: the binary is only run for its checks, and a
# debug build reads the (empty) folder at run time.
mkdir -p "$src/web/dist"
echo "building Il Conto $commit's checker (features $features), once" >&2
(
  cd "$src"
  CARGO_TARGET_DIR=$cache/target nice -n 10 cargo build --locked -p ilconto-server --bin ilconto \
    --no-default-features --features "$features" --jobs "${CARGO_BUILD_JOBS:-4}" >&2
)
cp "$cache/target/debug/ilconto" "$bin.tmp"
mv "$bin.tmp" "$bin"
echo "$bin"
