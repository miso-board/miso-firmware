#!/bin/sh
# Copy Xentonal into this repository from a Xentonal checkout.
#
#   tools/sync-xentonal.sh /path/to/xentonal
#
# The firmware builds the single header c/xentonal.h, compiled once in
# Core/Src/xtmap.c. It is copied rather than referenced so that this repository
# builds on its own wherever it is cloned. Core/Inc/xentonal.version records
# which Xentonal commit the copy came from; run this again to update it, and
# commit both files together.
set -eu

SRC=${1:?usage: tools/sync-xentonal.sh /path/to/xentonal}
HERE=$(cd "$(dirname "$0")/.." && pwd)

[ -f "$SRC/c/xentonal.h" ] || { echo "no c/xentonal.h under $SRC" >&2; exit 1; }

# Regenerate the header first, so the copy matches the checkout's sources.
make -C "$SRC/c" build >/dev/null

commit=$(git -C "$SRC" rev-parse HEAD)
dirty=""
if [ -n "$(git -C "$SRC" status --porcelain -- c)" ]; then
    dirty=" (with uncommitted changes in c/)"
    echo "warning: $SRC has uncommitted changes in c/; the copy won't match $commit" >&2
fi

cp "$SRC/c/xentonal.h" "$HERE/Core/Inc/xentonal.h"
printf 'xentonal %s%s\n' "$commit" "$dirty" > "$HERE/Core/Inc/xentonal.version"
echo "copied xentonal.h from $commit$dirty"
