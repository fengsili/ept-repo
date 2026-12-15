#!/bin/sh
# make-repo.sh — thin wrapper over the Node generator (src/cli.js).
#
# Kept so existing scripts/CI invoking `make-repo.sh <src> <out>` keep working.
# Passes all args and environment through unchanged.
#
# Env (all optional): REPO_BASE, EOP_BUILD, ARCHES, CHANNELS, COMPONENTS,
#   DEFAULT_COMPONENT, ORIGIN/LABEL/VERSION, NO_BYHASH=1, INDEX_FORMAT=deb822|json,
#   NO_XZ=1, NO_PDIFF=1, PDIFF_STATE_DIR, SIGNING_GNUPGHOME, SIGN_PASSPHRASE,
#   SIGN_UID, SIGN_KEY_ALGO.
# Example — x86_64 + aarch64, split-arch layout:
#   REPO_BASE=https://eop.eworkos.cc EOP_BUILD=/path/to/eop-build ARCHES="x86_64 aarch64" \
#   sh make-repo.sh . /tmp/public --split-arch
#
# The legacy Python generator (make-repo.py) is kept only as a behavioral
# reference oracle (used by scripts/conformance.mjs); it is not used to build.
HERE=$(cd "$(dirname "$0")" && pwd)
exec node "$HERE/src/cli.js" "$@"
