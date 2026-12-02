#!/bin/sh
# Fails when the development preview's crash probe
# (frontend/src/lib/crash-probe.ts) reached a production web build.
# Usage: scripts/check-crash-probe.sh [dist directory, default frontend/dist]
set -eu
dist=${1:-frontend/dist}
if [ ! -d "$dist" ]; then
  echo "check-crash-probe: $dist does not exist; build the web first" >&2
  exit 1
fi
if grep -rq "brandy-crash-probe" "$dist"; then
  echo "crash probe leaked into the build" >&2
  exit 1
fi
