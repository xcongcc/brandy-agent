#!/bin/sh
# Known-vulnerability scan for Go and npm dependencies (CI: security.yml).
# Needs network access, Go, bun, and jq. bun audit reads the root bun.lock and
# those in scripts/pi-contract, so node_modules is not needed. Acknowledged
# advisories are listed in scripts/audit-allow.txt.
set -eu
cd "$(dirname "$0")/.."

# Scanner version only; the vulnerability database is fetched on each run.
govulncheck=golang.org/x/vuln/cmd/govulncheck@v1.10.0
allowfile=scripts/audit-allow.txt
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
: >"$tmp/found"

# Install the scanner for the host once; GOOS below only selects the build
# list that it analyzes.
GOBIN="$tmp/bin" go install "$govulncheck"
for goos in linux darwin windows; do
  echo "== govulncheck GOOS=$goos"
  GOOS=$goos "$tmp/bin/govulncheck" -format json ./... >"$tmp/go-$goos.json"
  # Gate on symbol-level findings: code that calls the vulnerable function.
  jq -r 'select(.finding.trace[0].function? != null)
    | "\(.finding.osv)\t\(.finding.trace[0].module)@\(.finding.trace[0].version // "") fixed in \(.finding.fixed_version // "none") (GOOS='"$goos"') https://pkg.go.dev/vuln/\(.finding.osv)"' \
    "$tmp/go-$goos.json" >>"$tmp/found"
done

# The root lockfile and the pi versions the real pi contract tests install.
for dir in . scripts/pi-contract/min scripts/pi-contract/latest; do
  echo "== bun audit $dir"
  out="$tmp/bun-$(echo "$dir" | tr ./ __).json"
  status=0
  (cd "$dir" && bun audit --json) >"$out" || status=$?
  if ! jq -e 'type == "object"' "$out" >/dev/null 2>&1; then
    cat "$out"
    echo "bun audit failed in $dir (exit $status)"
    exit 1
  fi
  jq -r --arg dir "$dir" 'to_entries[] | .key as $pkg | .value[]
    | "\(.url | sub(".*/"; ""))\t\($pkg) \(.vulnerable_versions) \(.severity) \(.url) (\($dir)/bun.lock)"' \
    "$out" >>"$tmp/found"
done

# Compare with the acknowledgements.
sed -e 's/#.*//' "$allowfile" | awk 'NF' >"$tmp/allow"
bad=$(awk -v repo="${GITHUB_REPOSITORY:-}" '
  NF < 3 || $2 !~ /^https:\/\/github\.com\/[A-Za-z0-9_-]+\/brandy-agent\/issues\/[1-9][0-9]*$/ ||
  (repo != "" && index($2, "https://github.com/" repo "/issues/") != 1)
' "$tmp/allow")
if [ -n "$bad" ]; then
  echo "$bad"
  echo "each entry in $allowfile needs: <ID> <tracking issue URL> <reason>"
  exit 1
fi
cut -f1 "$tmp/found" | sort -u >"$tmp/found-ids"
awk '{print $1}' "$tmp/allow" | sort -u >"$tmp/allow-ids"
fail=0
for id in $(comm -12 "$tmp/found-ids" "$tmp/allow-ids"); do
  line=$(grep "^$id[[:space:]]" "$tmp/allow")
  if [ -n "${GITHUB_ACTIONS:-}" ]; then echo "::warning::acknowledged $line"; else echo "acknowledged: $line"; fi
done
for id in $(comm -23 "$tmp/found-ids" "$tmp/allow-ids"); do
  grep "^$id	" "$tmp/found" | sort -u
  fail=1
done
for id in $(comm -13 "$tmp/found-ids" "$tmp/allow-ids"); do
  echo "$id is no longer reported; remove it from $allowfile"
  fail=1
done
[ "$fail" -eq 0 ] || {
  echo "== vulnerabilities found"
  exit 1
}
echo "== ok"
