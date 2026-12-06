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
    | [.finding.osv, "go", "\(.finding.trace[0].module)@\(.finding.trace[0].version // "") fixed in \(.finding.fixed_version // "none") (GOOS='"$goos"') https://pkg.go.dev/vuln/\(.finding.osv)"] | @tsv' \
    "$tmp/go-$goos.json" >>"$tmp/found"
done

# The root lockfile and the pi versions the real pi contract tests install.
for dir in . scripts/pi-contract/min scripts/pi-contract/latest; do
  echo "== bun audit $dir"
  out="$tmp/bun-$(echo "$dir" | tr ./ __).json"
  status=0
  (cd "$dir" && bun audit --json) >"$out" || status=$?
  # Exit 1 means advisories only when Bun also reports findings.
  if ! jq -e 'type == "object"' "$out" >/dev/null 2>&1 ||
    ! findings=$(jq -r --arg lock "$dir/bun.lock" 'to_entries[] | .key as $pkg | .value[]
      | [(.url | sub(".*/"; "")), $lock, "\($pkg) \(.vulnerable_versions) \(.severity) \(.url) (\($lock))"] | @tsv' "$out") ||
    { [ "$status" -ne 0 ] && { [ "$status" -ne 1 ] || [ -z "$findings" ]; }; }; then
    cat "$out"
    echo "bun audit failed in $dir (exit $status)"
    exit 1
  fi
  if [ -n "$findings" ]; then printf '%s\n' "$findings" >>"$tmp/found"; fi
done

warning='acknowledged: '
if [ -n "${GITHUB_ACTIONS:-}" ]; then warning='::warning::acknowledged '; fi
sort -u "$tmp/found" >"$tmp/unique"
awk -F '\t' -v repo="${GITHUB_REPOSITORY:-}" -v allowfile="$allowfile" -v warning="$warning" '
  FILENAME == allowfile {
    sub(/#.*/, "")
    if ($0 ~ /^[[:space:]]*$/) next
    n = split($0, field, " ")
    issue = 2
    if (field[2] == "scripts/pi-contract/min/bun.lock" || field[2] == "scripts/pi-contract/latest/bun.lock") issue = 3
    if (n <= issue || field[issue] !~ /^https:\/\/github\.com\/[A-Za-z0-9_-]+\/brandy-agent\/issues\/[1-9][0-9]*$/ ||
        (repo != "" && index(field[issue], "https://github.com/" repo "/issues/") != 1)) {
      print
      invalid = 1
      next
    }
    key = issue == 3 ? field[1] " " field[2] : field[1]
    allow[key] = $0
    next
  }
  !invalid {
    scoped = $1 " " $2
    if ($1 in allow) seen[$1] = 1
    if (scoped in allow) seen[scoped] = 1
    if (!($1 in allow) && !(scoped in allow)) {
      print $1 "\t" $3
      fail = 1
    }
  }
  END {
    if (invalid) {
      print "each entry in " allowfile " needs: <ID> [exact pi fixture lockfile] <tracking issue URL> <reason>"
      exit 1
    }
    for (key in allow) {
      if (key in seen) print warning allow[key]
      else {
        print key " is no longer reported; remove it from " allowfile
        fail = 1
      }
    }
    exit fail
  }
' "$allowfile" "$tmp/unique" || {
  echo "== vulnerabilities found"
  exit 1
}
echo "== ok"
