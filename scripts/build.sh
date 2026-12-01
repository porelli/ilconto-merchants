#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# The whole run by hand, on any build host, as the workflow runs it
# (design §11.3): fetch, build, test, and sign only when given the key.
#
#   scripts/build.sh [--out release] [--previous <dir>] [--accept-large-change]
#                    [--countries CA,US,...] [--maxlag 5] [--pause 6500]
#
# Needs Node 24 (node on PATH, or NODE24=/path/to/bin) and the pinned
# Il Conto's binary (ILCONTO_BIN, else scripts/ilconto-bin.sh builds it
# once from ILCONTO_REPO, default ../ilconto).
#
# Signing: MERCHANTS_MINISIGN_KEY (the secret key file's text) or
# MERCHANTS_MINISIGN_KEY_FILE (its path), and MERCHANTS_MINISIGN_PASSWORD
# when it is encrypted. Without them the release is complete but unsigned:
# Il Conto refuses an unsigned index, so it can't be published as is.
#
# Exit codes are src/main.ts's: 0 ready, 1 a check failed, 3 a pack held
# back by the change guard.
set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
cd "$root"
[[ -n "${NODE24:-}" ]] && export PATH="$NODE24:$PATH"
major=$(node -p 'process.versions.node.split(".")[0]')
if (( major < 24 )); then
  echo "Node 24 or later is needed (this is $(node --version)); set NODE24 to its bin directory" >&2
  exit 2
fi

out=release
args=()
while (( $# > 0 )); do
  case "$1" in
    --out) out=$2; shift 2 ;;
    *) args+=("$1"); shift ;;
  esac
done

[[ -d node_modules ]] || npm ci --no-audit --no-fund
if [[ -z "${ILCONTO_BIN:-}" ]]; then
  ILCONTO_BIN=$(scripts/ilconto-bin.sh)
fi
export ILCONTO_BIN
if [[ -z "${MERCHANTS_MINISIGN_KEY:-}" && -n "${MERCHANTS_MINISIGN_KEY_FILE:-}" ]]; then
  MERCHANTS_MINISIGN_KEY=$(cat "$MERCHANTS_MINISIGN_KEY_FILE")
  export MERCHANTS_MINISIGN_KEY
fi
[[ -z "${MERCHANTS_MINISIGN_KEY:-}" ]] && echo "no MERCHANTS_MINISIGN_KEY: the release will not be signed" >&2

# A fresh folder each run: the previous release is read from --previous.
rm -rf "$out"
exec node src/main.ts build --out "$out" ${args[@]+"${args[@]}"}
