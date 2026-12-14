#!/bin/sh
# Copy Xentonal into this repository from a Xentonal checkout.
#
#   tools/sync-xentonal.sh /path/to/xentonal
#
# Two copies, always from the same commit, so the board and the companion run
# the same maths:
#
#   Core/Inc/xentonal.h          the C single header, compiled in Core/Src/xtmap.c
#   companion/src/lib/xentonal/  the TypeScript port's sources
#
# They are copied rather than referenced so that this repository builds on its
# own wherever it is cloned. Core/Inc/xentonal.version records which Xentonal
# commit both came from. Run this again to update them, and commit everything
# it changes together.
set -eu

SRC=${1:?usage: tools/sync-xentonal.sh /path/to/xentonal}
HERE=$(cd "$(dirname "$0")/.." && pwd)

[ -f "$SRC/c/xentonal.h" ] || { echo "no c/xentonal.h under $SRC" >&2; exit 1; }
[ -f "$SRC/js/src/index.ts" ] || { echo "no js/src/index.ts under $SRC" >&2; exit 1; }

# Regenerate the header first, so the copy matches the checkout's sources.
make -C "$SRC/c" build >/dev/null

commit=$(git -C "$SRC" rev-parse HEAD)
dirty=""
if [ -n "$(git -C "$SRC" status --porcelain -- c js/src)" ]; then
    dirty=" (with uncommitted changes)"
    echo "warning: $SRC has uncommitted changes in c/ or js/src/; the copy won't match $commit" >&2
fi

cp "$SRC/c/xentonal.h" "$HERE/Core/Inc/xentonal.h"

TS="$HERE/companion/src/lib/xentonal"
rm -rf "$TS"
mkdir -p "$TS"
cp "$SRC"/js/src/*.ts "$TS/"
printf 'xentonal %s%s\n' "$commit" "$dirty" > "$HERE/Core/Inc/xentonal.version"
echo "copied xentonal.h and the TypeScript port from $commit$dirty"
