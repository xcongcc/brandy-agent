#!/bin/sh
# Runs the real pi contract tests in internal/agent against each pi pinned in
# scripts/pi-contract: min is the supported floor (piinfo.Min) and latest the
# newest tested release. Needs Go, bun, Node >= 22.19, and npm registry access.
# pi runs with a temporary HOME and PI_CODING_AGENT_DIR, so the user's pi, its
# settings, and its sign-ins are never touched. CI: the frontend job.
set -eu
cd "$(dirname "$0")/.."
root=$(pwd)
pattern='RealPi|RealCompanion'
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

# pi gets its own HOME; keep Go's caches where they are.
GOCACHE=$(go env GOCACHE)
GOMODCACHE=$(go env GOMODCACHE)
GOPATH=$(go env GOPATH)
GOENV=$(go env GOENV)
export GOCACHE GOMODCACHE GOPATH GOENV

# Every test the pattern selects must run and pass; a skip means the test
# did not reach pi.
go test -list "$pattern" ./internal/agent >"$tmp/list"
grep '^Test' "$tmp/list" | sort >"$tmp/expected" || true
if [ ! -s "$tmp/expected" ]; then
  cat "$tmp/list"
  echo "no test in ./internal/agent matches $pattern"
  exit 1
fi

for version in min latest; do
  dir="$root/scripts/pi-contract/$version"
  echo "== pi-contract/$version: install"
  (cd "$dir" && bun install --frozen-lockfile --ignore-scripts)
  cli="$dir/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js"
  mkdir -p "$tmp/$version/home" "$tmp/$version/agent"
  echo "== pi-contract/$version: pi $(node "$cli" --version)"
  status=0
  HOME="$tmp/$version/home" PI_CODING_AGENT_DIR="$tmp/$version/agent" \
    BRANDY_AGENT_INTEGRATION=1 BRANDY_AGENT_PI="$cli" \
    go test -count=1 -v -run "$pattern" ./internal/agent >"$tmp/$version.out" 2>&1 || status=$?
  cat "$tmp/$version.out"
  [ "$status" -eq 0 ] || {
    echo "pi-contract/$version: go test failed (exit $status)"
    exit 1
  }
  if grep -q -- '--- SKIP' "$tmp/$version.out"; then
    echo "pi-contract/$version: a real pi test was skipped"
    exit 1
  fi
  sed -n 's/^--- PASS: \(Test[^ ]*\) .*/\1/p' "$tmp/$version.out" | sort >"$tmp/$version.passed"
  missing=$(comm -23 "$tmp/expected" "$tmp/$version.passed")
  if [ -n "$missing" ]; then
    echo "pi-contract/$version: these tests did not pass:"
    echo "$missing"
    exit 1
  fi
done
echo "== ok"
