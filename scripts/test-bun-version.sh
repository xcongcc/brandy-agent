#!/bin/sh
# Run scripts/check-bun-version.sh against copies of the repository files with
# one injected drift per case, and check that it passes or fails as expected.
set -eu

cd "$(dirname "$0")/.."
root=$(pwd)

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT INT TERM

files="package.json README.md README.zh.md docs-user/en/guide/install.md docs-user/zh/guide/install.md docs-dev/development.md docs-dev/development.zh.md"

failures=0

# fresh copies the checked files into $tmp/case.
fresh() {
  rm -rf "$tmp/case"
  mkdir -p "$tmp/case/.github/workflows"
  for wf in .github/workflows/*.yml .github/workflows/*.yaml; do
    [ -f "$wf" ] && cp "$wf" "$tmp/case/.github/workflows/"
  done
  for f in $files; do
    mkdir -p "$tmp/case/$(dirname "$f")"
    cp "$f" "$tmp/case/$f"
  done
}

# edit FILE SED_SCRIPT applies a sed edit to a copied file and fails the case
# setup if the edit changed nothing.
edit() {
  sed "$2" "$tmp/case/$1" >"$tmp/edit"
  if cmp -s "$tmp/edit" "$tmp/case/$1"; then
    echo "test-bun-version: setup edit did not change $1: $2" >&2
    exit 1
  fi
  mv "$tmp/edit" "$tmp/case/$1"
}

# edit_first FILE OLD NEW replaces the first line equal to OLD (ignoring
# leading spaces) with NEW at the same indentation; an empty NEW deletes it.
edit_first() {
  awk -v old="$2" -v new="$3" '
    !done { line = $0; sub(/^ */, "", line)
      if (line == old) { done = 1; if (new == "") next; match($0, /^ */); print substr($0, 1, RLENGTH) new; next } }
    { print }
  ' "$tmp/case/$1" >"$tmp/edit"
  if cmp -s "$tmp/edit" "$tmp/case/$1"; then
    echo "test-bun-version: setup edit did not change $1: $2" >&2
    exit 1
  fi
  mv "$tmp/edit" "$tmp/case/$1"
}

# workflow NAME writes an extra workflow from stdin into the copy, with
# `@@` replaced by a double quote.
workflow() {
  sed 's/@@/"/g' >"$tmp/case/.github/workflows/$1"
}

# expect pass|fail NAME runs the check on $tmp/case.
expect() {
  if sh "$root/scripts/check-bun-version.sh" "$tmp/case" >"$tmp/out" 2>&1; then
    got=pass
  else
    got=fail
  fi
  if [ "$got" = "$1" ]; then
    echo "ok   $2"
  else
    echo "FAIL $2: expected $1, got $got" >&2
    sed 's/^/     /' "$tmp/out" >&2
    failures=$((failures + 1))
  fi
}

pin=$(sed -n 's/^[[:space:]]*"packageManager":[[:space:]]*"bun@\([^"]*\)".*$/\1/p' package.json)
[ -n "$pin" ] || {
  echo "test-bun-version: package.json has no packageManager pin" >&2
  exit 1
}

fresh
expect pass "repository files agree"

fresh
edit README.md "s#\[Bun\](https://bun.sh/) $pin#[Bun](https://bun.sh/) 0.0.1#"
expect fail "README states another Bun version"

fresh
edit docs-dev/development.zh.md "s#^- Bun $pin#- Bun 0.0.1#"
expect fail "development guide states another Bun version"

fresh
edit_first .github/workflows/ci.yml "bun-version-file: package.json" "bun-version: $pin"
expect fail "workflow step uses bun-version"

fresh
edit_first .github/workflows/release.yml "bun-version-file: package.json" ""
expect fail "setup-bun step without bun-version-file"

fresh
workflow extra.yaml <<'YAML'
jobs:
  web:
    runs-on: ubuntu-latest
    steps:
      - uses: oven-sh/setup-bun@v2
      - run: bun install
YAML
expect fail "setup-bun step in a .yaml workflow without bun-version-file"

fresh
workflow extra.yml <<'YAML'
jobs:
  web:
    runs-on: ubuntu-latest
    steps:
      - name: Setup Bun
        uses: oven-sh/setup-bun@v2
      - run: bun install
YAML
expect fail "named setup-bun step without with"

fresh
workflow extra.yml <<'YAML'
jobs:
  web:
    runs-on: ubuntu-latest
    steps:
      - name: Setup Bun
        uses: @@oven-sh/setup-bun@v2@@
      - name: Other
        with:
          bun-version-file: package.json
      - run: bun install
YAML
expect fail "bun-version-file in the next step does not count"

fresh
workflow extra.yml <<'YAML'
jobs:
  web:
    runs-on: ubuntu-latest
    steps:
      - name: Setup Bun
        uses: oven-sh/setup-bun@v2
        with:
          bun-version-file: 'package.json'
      - uses: oven-sh/setup-bun@v2 # pinned
        with:
          # the pin
          bun-version-file: @@package.json@@ # packageManager
      - with:
          bun-version-file: package.json
        uses: oven-sh/setup-bun@v2
YAML
printf '      - uses: oven-sh/setup-bun@v2\r\n        with:\r\n          bun-version-file: package.json\r\n' >>"$tmp/case/.github/workflows/extra.yml"
expect pass "quoted, commented, reordered, and CRLF bun-version-file"

fresh
edit package.json '/"packageManager"/d'
expect fail "packageManager removed"

fresh
edit package.json "s#\"bun@$pin\"#\"bun@latest\"#"
expect fail "packageManager is not an exact version"

fresh
edit package.json 's#"@types/bun": "[^"]*"#"@types/bun": "0.0.1"#'
expect pass "@types/bun differs from the pin"

if [ "$failures" -ne 0 ]; then
  echo "test-bun-version: $failures case(s) failed" >&2
  exit 1
fi
echo "test-bun-version: ok"
