#!/bin/sh
# Check that every copy of the Bun runtime version follows the pin.
#
# The pin is `packageManager` in package.json (`bun@X.Y.Z`). Every
# `oven-sh/setup-bun` step in .github/workflows must read it through
# `bun-version-file: package.json`, and the Bun version stated in the docs must
# equal it. `@types/bun` is a type dependency updated by Dependabot and is not
# checked.
#
# Usage: sh scripts/check-bun-version.sh [root]
set -eu

root=${1:-$(cd "$(dirname "$0")/.." && pwd)}
cd "$root"

fail=0
err() {
  echo "check-bun-version: $*" >&2
  fail=1
}

semver='[0-9][0-9]*\.[0-9][0-9]*\.[0-9][0-9]*'

pin=$(sed -n 's/^[[:space:]]*"packageManager":[[:space:]]*"bun@\([^"]*\)".*$/\1/p' package.json)
if [ -z "$pin" ]; then
  echo "check-bun-version: package.json needs \"packageManager\": \"bun@X.Y.Z\"" >&2
  exit 1
fi
if ! printf '%s\n' "$pin" | grep -qx "$semver"; then
  echo "check-bun-version: packageManager bun@$pin is not an exact X.Y.Z version" >&2
  exit 1
fi

for wf in .github/workflows/*.yml .github/workflows/*.yaml; do
  [ -f "$wf" ] || continue
  if grep -n 'bun-version:' "$wf" >/dev/null; then
    err "$wf: remove bun-version; use bun-version-file: package.json"
  fi
  # Each setup-bun step must contain `bun-version-file: package.json` (quoted
  # or not, with an optional comment) somewhere in the step: the list item from
  # its `- ` line to the next item or the end of the list.
  awk -v file="$wf" -v q="'" '
    function indent(s) { match(s, /^ */); return RLENGTH }
    function close_step() {
      if (in_step && !ok) { printf "%s:%d: setup-bun step lacks bun-version-file: package.json\n", file, start; bad = 1 }
      in_step = 0
    }
    BEGIN {
      uses_re = "^ *(- +)?uses: *[\"" q "]?oven-sh/setup-bun@"
      file_re = "^ *(- +)?bun-version-file: *[\"" q "]?package\\.json[\"" q "]? *(#.*)?$"
    }
    {
      sub(/\r$/, "")
      if (in_step && $0 !~ /^[[:space:]]*$/ && $0 !~ /^[[:space:]]*#/) {
        i = indent($0)
        if (i < step_indent || (i == step_indent && $0 ~ /^ *- /)) close_step()
      }
      if ($0 ~ /^ *- /) { item_indent = indent($0); item_file = 0 }
      if ($0 ~ file_re) { item_file = 1; if (in_step) ok = 1 }
      if (!in_step && $0 ~ uses_re) {
        in_step = 1; start = NR
        if ($0 ~ /^ *- /) step_indent = indent($0); else step_indent = item_indent
        ok = item_file
      }
    }
    END { close_step(); exit bad }
  ' "$wf" >&2 || fail=1
done

docs="README.md README.zh.md docs-user/en/guide/install.md docs-user/zh/guide/install.md docs-dev/development.md docs-dev/development.zh.md"
for doc in $docs; do
  if [ ! -f "$doc" ]; then
    err "$doc: missing"
    continue
  fi
  found=$(
    {
      grep -o "\[Bun\](https://bun\.sh/) $semver" "$doc" || true
      grep -o "^- Bun $semver" "$doc" || true
    } | grep -o "$semver\$" || true
  )
  if [ -z "$found" ]; then
    err "$doc: no Bun version found; it must state Bun $pin"
    continue
  fi
  for v in $found; do
    [ "$v" = "$pin" ] || err "$doc: states Bun $v, but packageManager pins bun@$pin"
  done
done

[ "$fail" -eq 0 ] || exit 1
echo "check-bun-version: bun@$pin"
