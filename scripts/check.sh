#!/bin/sh
set -eu
cd "$(dirname "$0")/.."

echo "== gofmt"
unformatted=$(gofmt -l $(git ls-files '*.go' ':(exclude).agents/**'))
if [ -n "$unformatted" ]; then
  echo "$unformatted"
  echo "run 'go fmt ./...'"
  exit 1
fi

echo "== go mod tidy"
go mod tidy -diff

# go.mod ignores node_modules, where npm packages can ship Go code.
echo "== go build"
go build ./...
echo "== go vet"
go vet ./...
echo "== go test"
go test ./...
echo "== release script and license tests"
sh scripts/test-release-verify.sh
bun test scripts/release-licenses.test.ts scripts/release-bundles.test.ts
echo "== vite+ format, lint, and typecheck"
bun run check:web
echo "== bridge tests"
bun run test:bridge
echo "== frontend tests"
bun run test
echo "== frontend build"
bun run build:web
# The development preview's crash probe (frontend/src/lib/crash-probe.ts) must
# not reach the shipped bundle.
if grep -rq "brandy-crash-probe" frontend/dist; then
  echo "crash probe leaked into the build"
  exit 1
fi
echo "== docs-user build"
bun run docs:build
echo "== ok"
