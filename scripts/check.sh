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
# -race needs cgo and a C compiler; without one this step fails.
echo "== go test (race)"
go test -race ./...
echo "== release script, license, workflow, policy-diff, Go test report, and audit tests"
sh scripts/test-release-verify.sh
bun test scripts/release-licenses.test.ts scripts/release-bundles.test.ts scripts/release-notes.test.ts scripts/workflows.test.ts scripts/policy-diff.test.ts scripts/go-test-report.test.ts scripts/audit.test.ts
echo "== bun version pin"
sh scripts/check-bun-version.sh
sh scripts/test-bun-version.sh
echo "== vite+ format, lint, and typecheck"
bun run check:web
echo "== bridge tests"
bun run test:bridge
echo "== frontend tests"
bun run test
echo "== frontend build"
bun run build:web
sh scripts/check-crash-probe.sh
echo "== docs-user build"
bun run docs:build
echo "== ok"
