#!/bin/sh
# Ad-hoc signs a cross-built app from Linux with rcodesign (https://github.com/indygreg/apple-platform-rs).
# Apple Silicon refuses to run unsigned code. On a Mac, `npm run package:mac` does this by itself.
# Usage: scripts/sign-adhoc.sh path/to/Umbra.app
set -eu
"${RCODESIGN:-rcodesign}" sign "$1"
