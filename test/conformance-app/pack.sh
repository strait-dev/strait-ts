#!/bin/sh
# Builds @strait/ts from this checkout, packs it as customers get it, and installs the tarball here.
# With STRAIT_TS_TARBALL set, installs that tarball instead of packing one.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../.." && pwd)
if [ -n "${STRAIT_TS_TARBALL:-}" ]; then
  cp "$STRAIT_TS_TARBALL" "$here/strait-ts.tgz"
else
  cd "$root"
  bun install --frozen-lockfile
  bun run build
  bun pm pack --filename "$here/strait-ts.tgz"
fi
cd "$here"
rm -rf node_modules bun.lock
bun install
