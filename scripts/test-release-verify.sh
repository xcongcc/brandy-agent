#!/bin/sh
# Run `scripts/release.sh verify` against synthetic releases served by a stub
# `gh`. Each case builds a draft from local files, the way GitHub would report
# it (asset ids, sha256 digests, SHA256SUMS, update manifests), and checks that
# the verification passes or fails with the expected message.
#
# The stub serves only GET-style `gh api` reads, refuses every write flag, and
# refuses to download anything except SHA256SUMS and update-*.json, so a case
# also fails if the verification writes or downloads a package.
set -eu

cd "$(dirname "$0")/.."
root=$(pwd)

command -v jq >/dev/null 2>&1 || {
  echo "test-release-verify: jq is required" >&2
  exit 1
}
if command -v sha256sum >/dev/null 2>&1; then
  sha256() { sha256sum "$1" | cut -d' ' -f1; }
else
  sha256() { shasum -a 256 "$1" | cut -d' ' -f1; }
fi

v=1.2.3
tag=v$v
repo=example/brandy-agent
download=https://github.com/$repo/releases/download/$tag

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
mkdir "$tmp/bin"

cat >"$tmp/bin/gh" <<'EOF'
#!/bin/sh
set -eu
printf '%s\n' "$*" >>"$STUB_LOG"
case "${1:-}" in
  repo)
    printf '%s\n' "$STUB_REPO"
    exit 0
    ;;
  api) shift ;;
  *)
    echo "stub gh: unsupported command: $*" >&2
    exit 1
    ;;
esac
jq_expr=
endpoint=
while [ "$#" -gt 0 ]; do
  case "$1" in
    --paginate) ;;
    -H) shift ;;
    --jq)
      shift
      jq_expr=$1
      ;;
    -*)
      echo "stub gh: refusing $1; the verification must be read-only" >&2
      exit 1
      ;;
    *) endpoint=$1 ;;
  esac
  shift
done
release="$STUB_DIR/release.json"
base="repos/$STUB_REPO/releases"
out="$STUB_DIR/.out"
case "$endpoint" in
  "$base?per_page=100")
    jq '[.]' "$release" >"$out"
    ;;
  "$base/assets/"*)
    id=${endpoint#"$base/assets/"}
    name=$(jq -r --arg id "$id" '.assets[] | select((.id | tostring) == $id) | .name' "$release")
    case "$name" in
      SHA256SUMS | update-*.json) cat "$STUB_DIR/files/$name" >"$out" ;;
      "")
        echo "stub gh: HTTP 404 $endpoint" >&2
        exit 1
        ;;
      *)
        echo "stub gh: refusing to download package $name" >&2
        exit 1
        ;;
    esac
    ;;
  "$base/$(jq -r .id "$release")")
    cp "$release" "$out"
    ;;
  *)
    echo "stub gh: HTTP 404 $endpoint" >&2
    exit 1
    ;;
esac
if [ -n "$jq_expr" ]; then
  jq -r "$jq_expr" "$out"
else
  cat "$out"
fi
EOF
chmod +x "$tmp/bin/gh"

# The packages a complete draft carries; keep in sync with the build and
# scripts/release-notes-header.md.
packages="brandy-agent-$v-arm64.dmg brandy-agent-$v-amd64.dmg
brandy-agent-setup-$v-arm64.exe brandy-agent-setup-$v-amd64.exe
brandy-agent_${v}_amd64.deb brandy-agent_${v}_arm64.deb
brandy-agent-$v-1.x86_64.rpm brandy-agent-$v-1.aarch64.rpm
brandy-agent-$v-linux-amd64.tar.gz brandy-agent-$v-linux-arm64.tar.gz
brandy-agent-$v-darwin-amd64.tar.gz brandy-agent-$v-darwin-arm64.tar.gz
brandy-agent-$v-windows-amd64.tar.gz brandy-agent-$v-windows-arm64.tar.gz
install.sh install.ps1"

# new_case <name>: a complete draft's files under $tmp/<name>/files.
new_case() {
  dir=$tmp/$1
  mkdir -p "$dir/files"
  for name in $packages; do
    printf 'synthetic %s\n' "$name" >"$dir/files/$name"
  done
  for platform in darwin-arm64 darwin-amd64 linux-arm64 linux-amd64 windows-arm64 windows-amd64; do
    jq -n --arg v "$v" --arg url "$download/brandy-agent-$v-$platform.tar.gz" \
      '{version: $v, url: $url, signature: "synthetic"}' >"$dir/files/update-$platform.json"
  done
  write_sums "$1"
}

# write_sums <name>: SHA256SUMS for the packages currently in the case.
write_sums() {
  dir=$tmp/$1
  : >"$dir/files/SHA256SUMS"
  for file in "$dir"/files/*; do
    name=${file##*/}
    case "$name" in
      SHA256SUMS) continue ;;
    esac
    printf '%s  %s\n' "$(sha256 "$file")" "$name" >>"$dir/files/SHA256SUMS"
  done
}

# publish_case <name>: the release object GitHub would return for the files.
publish_case() {
  dir=$tmp/$1
  id=1000
  for file in "$dir"/files/*; do
    id=$((id + 1))
    printf '%s %s sha256:%s\n' "$id" "${file##*/}" "$(sha256 "$file")"
  done | jq -Rn --arg tag "$tag" '{
    id: 42,
    tag_name: $tag,
    draft: true,
    assets: [inputs | split(" ") | {id: (.[0] | tonumber), name: .[1], digest: .[2]}]
  }' >"$dir/release.json"
}

failures=0

# edit_manifest <name> <platform> <jq filter>: rewrite one update manifest.
edit_manifest() {
  file=$tmp/$1/files/update-$2.json
  jq "$3" "$file" >"$file.next"
  mv "$file.next" "$file"
}

# expect <name> pass|fail [message]
expect() {
  name=$1
  want=$2
  message=${3:-}
  : >"$tmp/$name/gh.log"
  status=0
  STUB_DIR=$tmp/$name STUB_REPO=$repo STUB_LOG=$tmp/$name/gh.log PATH="$tmp/bin:$PATH" \
    sh "$root/scripts/release.sh" verify "$v" >"$tmp/$name/out" 2>&1 || status=$?
  ok=1
  if [ "$want" = pass ]; then
    [ "$status" -eq 0 ] || ok=0
  else
    [ "$status" -ne 0 ] || ok=0
    grep -Fq "$message" "$tmp/$name/out" || ok=0
  fi
  if grep -q 'stub gh:' "$tmp/$name/out"; then
    ok=0
  fi
  if [ "$ok" -eq 1 ]; then
    printf 'ok   %s\n' "$name"
  else
    printf 'FAIL %s (expected %s%s, exit %s)\n' "$name" "$want" "${message:+: $message}" "$status"
    sed 's/^/     /' "$tmp/$name/out"
    failures=$((failures + 1))
  fi
}

new_case pass
publish_case pass
expect pass pass

new_case missing-deb
rm "$tmp/missing-deb/files/brandy-agent_${v}_amd64.deb"
write_sums missing-deb
publish_case missing-deb
expect missing-deb fail "draft $tag is missing brandy-agent_${v}_amd64.deb"

new_case missing-install-script
rm "$tmp/missing-install-script/files/install.sh"
write_sums missing-install-script
publish_case missing-install-script
expect missing-install-script fail "draft $tag is missing install.sh"

# The package changed after SHA256SUMS was written.
new_case digest-mismatch
printf 'rebuilt\n' >>"$tmp/digest-mismatch/files/brandy-agent-$v-arm64.dmg"
publish_case digest-mismatch
expect digest-mismatch fail "digest mismatch for brandy-agent-$v-arm64.dmg"

# The darwin archive is only reachable through its manifest.
new_case manifest-target-missing
rm "$tmp/manifest-target-missing/files/brandy-agent-$v-darwin-arm64.tar.gz"
write_sums manifest-target-missing
publish_case manifest-target-missing
expect manifest-target-missing fail \
  "draft $tag is missing brandy-agent-$v-darwin-arm64.tar.gz"

new_case missing-digest
publish_case missing-digest
jq --arg name "brandy-agent-$v-amd64.dmg" '(.assets[] | select(.name == $name) | .digest) = null' \
  "$tmp/missing-digest/release.json" >"$tmp/missing-digest/release.next"
mv "$tmp/missing-digest/release.next" "$tmp/missing-digest/release.json"
expect missing-digest fail "draft asset has no digest: brandy-agent-$v-amd64.dmg"

new_case manifest-version
edit_manifest manifest-version linux-amd64 '.version = "1.2.2"'
write_sums manifest-version
publish_case manifest-version
expect manifest-version fail "update-linux-amd64.json has version '1.2.2', expected $v"

new_case manifest-other-repo
edit_manifest manifest-other-repo linux-amd64 \
  ".url = \"https://github.com/other/brandy-agent/releases/download/$tag/brandy-agent-$v-linux-amd64.tar.gz\""
write_sums manifest-other-repo
publish_case manifest-other-repo
expect manifest-other-repo fail "update-linux-amd64.json points at 'https://github.com/other/brandy-agent/"

new_case manifest-other-tag
edit_manifest manifest-other-tag linux-amd64 \
  ".url = \"https://github.com/$repo/releases/download/v1.2.2/brandy-agent-$v-linux-amd64.tar.gz\""
write_sums manifest-other-tag
publish_case manifest-other-tag
expect manifest-other-tag fail "update-linux-amd64.json points at 'https://github.com/$repo/releases/download/v1.2.2/"

# The Windows archive is not in the header, so only the SHA256SUMS coverage
# check sees that it is unlisted.
new_case package-not-summed
grep -v " brandy-agent-$v-windows-arm64.tar.gz\$" "$tmp/package-not-summed/files/SHA256SUMS" \
  >"$tmp/package-not-summed/SHA256SUMS.next"
mv "$tmp/package-not-summed/SHA256SUMS.next" "$tmp/package-not-summed/files/SHA256SUMS"
publish_case package-not-summed
expect package-not-summed fail "SHA256SUMS does not cover: brandy-agent-$v-windows-arm64.tar.gz"

new_case manifest-not-summed
sed '/ update-linux-amd64\.json$/d' "$tmp/manifest-not-summed/files/SHA256SUMS" \
  >"$tmp/manifest-not-summed/SHA256SUMS.next"
mv "$tmp/manifest-not-summed/SHA256SUMS.next" "$tmp/manifest-not-summed/files/SHA256SUMS"
publish_case manifest-not-summed
expect manifest-not-summed fail 'SHA256SUMS does not cover: update-linux-amd64.json'

new_case manifest-signature-changed
edit_manifest manifest-signature-changed linux-amd64 '.signature = "other-signature"'
publish_case manifest-signature-changed
expect manifest-signature-changed fail 'digest mismatch for update-linux-amd64.json'

new_case sums-name-absent
printf '%s  %s\n' "$(printf '0%.0s' $(seq 64))" "brandy-agent-$v-extra.bin" \
  >>"$tmp/sums-name-absent/files/SHA256SUMS"
publish_case sums-name-absent
expect sums-name-absent fail "SHA256SUMS lists brandy-agent-$v-extra.bin, which is not in draft $tag"

new_case delta
printf 'synthetic delta\n' >"$tmp/delta/files/brandy-agent-$v-darwin-arm64.delta"
write_sums delta
publish_case delta
expect delta fail "draft $tag has delta assets"

if ! sh "$root/scripts/release.sh" >"$tmp/no-action.log" 2>&1 ||
  ! grep -Fq 'build writes packages locally' "$tmp/no-action.log"; then
  echo 'not ok   no action defaults to help' >&2
  failures=$((failures + 1))
fi
if sh "$root/scripts/release.sh" build --upload=true >"$tmp/local-upload.log" 2>&1 ||
  ! grep -Fq 'use the explicit upload action' "$tmp/local-upload.log"; then
  echo 'not ok   local build rejects upload flags' >&2
  failures=$((failures + 1))
fi
if GITHUB_ACTIONS=false GITHUB_REF_TYPE=branch sh "$root/scripts/release.sh" upload >"$tmp/ci-only.log" 2>&1 ||
  ! grep -Fq 'upload requires a tagged GitHub Actions run' "$tmp/ci-only.log"; then
  echo 'not ok   upload is restricted to tagged CI' >&2
  failures=$((failures + 1))
fi

mkdir "$tmp/target-bin"
cat >"$tmp/target-bin/gh" <<'EOF'
#!/bin/sh
set -eu
case "$*" in
  'api --hostname github.com user --jq .login') printf '%s\n' "$TEST_ACTUAL_ACTOR" ;;
  'repo view example/brandy-agent --json nameWithOwner --jq .nameWithOwner') printf '%s\n' "$TEST_ACTUAL_REPO" ;;
  *) printf 'unexpected gh command: %s\n' "$*" >&2; exit 23 ;;
esac
EOF
cat >"$tmp/target-bin/bun" <<'EOF'
#!/bin/sh
printf '%s\n' 'unexpected Bun invocation before target validation' >&2
exit 23
EOF
chmod +x "$tmp/target-bin/gh" "$tmp/target-bin/bun"
git init -q --bare --initial-branch=fixture "$tmp/target.git"
git --git-dir="$tmp/target.git" remote add origin git@github.com:example/brandy-agent.git

expect_target_failure() {
  name=$1 actor=$2 response_repo=$3 message=$4
  if PATH="$tmp/target-bin:$PATH" GIT_DIR="$tmp/target.git" GIT_ALLOW_PROTOCOL=file \
    BRANDY_AGENT_RELEASE_ACTOR=maintainer BRANDY_AGENT_RELEASE_REPO=example/brandy-agent \
    TEST_ACTUAL_ACTOR="$actor" TEST_ACTUAL_REPO="$response_repo" \
    sh "$root/scripts/release.sh" publish "$v" >"$tmp/target.log" 2>&1 ||
    ! grep -Fq "$message" "$tmp/target.log" ||
    grep -Fq 'unexpected Bun invocation before target validation' "$tmp/target.log"; then
    echo "not ok   $name" >&2
    cat "$tmp/target.log" >&2
    failures=$((failures + 1))
  else
    echo "ok   $name"
  fi
}

expect_target_failure wrong-login personal example/brandy-agent 'gh login does not match'
expect_target_failure wrong-repo maintainer elsewhere/brandy-agent 'GitHub repository does not match'
git --git-dir="$tmp/target.git" remote set-url --push origin git@github.com:elsewhere/brandy-agent.git
expect_target_failure wrong-push maintainer example/brandy-agent 'origin fetch and push must both use'

mkdir -p "$tmp/upload/scripts" "$tmp/upload/.cache" "$tmp/upload-bin"
cp "$root/scripts/release.sh" "$tmp/upload/scripts/release.sh"
cp "$root/VERSION" "$tmp/upload/VERSION"
git init -q "$tmp/upload"
cat >"$tmp/upload-bin/bun" <<'EOF'
#!/bin/sh
[ "$1 $2" = 'scripts/release-bundles.ts assemble' ] || exit 21
if [ "$TEST_ASSEMBLY" = invalid ]; then
  echo 'fixture: changed after package verification' >&2
  exit 1
fi
EOF
cat >"$tmp/upload-bin/gh" <<'EOF'
#!/bin/sh
printf '%s\n' "$*" >> "$TEST_GH_CALLS"
case "$1 $2" in
  "api repos/example/brandy-agent/git/ref/tags/$GITHUB_REF_NAME")
    if [ "$TEST_ASSEMBLY" = moved ]; then echo 'commit another-commit'; else echo 'commit verified-commit'; fi ;;
  'api --paginate')
    case "$3" in
      *'/releases?per_page=100') echo 42 ;;
      *'/releases/42/assets?per_page=100') : ;;
      *) exit 23 ;;
    esac ;;
  'api repos/example/brandy-agent/releases/42') printf '%s false\n' "$GITHUB_REF_NAME" ;;
  *) exit 23 ;;
esac
EOF
chmod +x "$tmp/upload-bin/bun" "$tmp/upload-bin/gh"

expect_upload_failure() {
  test_assembly=$1 message=$2
  : >"$tmp/upload.calls"
  if PATH="$tmp/upload-bin:$PATH" TEST_GH_CALLS="$tmp/upload.calls" TEST_ASSEMBLY="$test_assembly" \
    GITHUB_REPOSITORY=example/brandy-agent GITHUB_ACTIONS=true GITHUB_REF_TYPE=tag GITHUB_REF_NAME="$tag" \
    GITHUB_SHA=verified-commit BRANDY_AGENT_VERSION="$v" \
    sh "$tmp/upload/scripts/release.sh" upload parts >"$tmp/upload.log" 2>&1 ||
    ! grep -Fq "$message" "$tmp/upload.log" ||
    grep -Eq '^release | -X (POST|PATCH|DELETE) ' "$tmp/upload.calls"; then
    echo "not ok   upload-$test_assembly" >&2
    cat "$tmp/upload.log" >&2
    failures=$((failures + 1))
  else
    echo "ok   upload-$test_assembly"
  fi
}

expect_upload_failure invalid 'changed after package verification'
expect_upload_failure moved 'no longer points to the verified commit'
expect_upload_failure existing 'refusing to change a published or replaced release'

# A draft created moments ago can answer 404. Upload retries only that, only
# for a draft it just created, and fails at once on any other error.
mkdir -p "$tmp/new-draft-bin"
cat >"$tmp/new-draft-bin/bun" <<'EOF'
#!/bin/sh
[ "$1 $2" = 'scripts/release-bundles.ts assemble' ] || exit 21
mkdir -p "$4" && printf 'asset\n' >"$4/asset.bin"
EOF
cat >"$tmp/new-draft-bin/sleep" <<'EOF'
#!/bin/sh
printf '%s\n' "$1" >>"$TEST_STATE/sleeps"
EOF
cat >"$tmp/new-draft-bin/gh" <<'EOF'
#!/bin/sh
printf '%s\n' "$*" >>"$TEST_STATE/calls"
case "$1 ${2:-}" in
  'release create') : >"$TEST_STATE/created"; exit 0 ;;
  'api '*) ;;
  *) exit 23 ;;
esac
case "$*" in
  *'/git/ref/tags/'*) echo 'commit verified-commit' ;;
  *'/releases?per_page=100'*)
    if [ "$TEST_EXISTING" = 1 ]; then
      echo 42
    elif [ -f "$TEST_STATE/created" ]; then
      n=$(($(cat "$TEST_STATE/lists") + 1))
      echo "$n" >"$TEST_STATE/lists"
      [ "$n" -le "$TEST_LIST_MISSES" ] || echo 42
    fi ;;
  *'/releases/42/assets?per_page=100'*)
    n=$(($(cat "$TEST_STATE/assets" 2>/dev/null || echo 0) + 1))
    echo "$n" >"$TEST_STATE/assets"
    if [ "$n" -le "$TEST_FAILURES" ]; then
      echo "gh: $TEST_ERROR" >&2
      exit 1
    fi ;;
  *'/releases/42 --jq'*) printf '%s true\n' "$GITHUB_REF_NAME" ;;
  *'-X POST'*'https://uploads.github.com/repos/example/brandy-agent/releases/42/assets') : ;;
  *) exit 23 ;;
esac
EOF
chmod +x "$tmp/new-draft-bin/bun" "$tmp/new-draft-bin/sleep" "$tmp/new-draft-bin/gh"

# expect_new_draft <name> <existing> <list misses> <asset failures> <error> <want> <asset reads> <sleeps> [message]
expect_new_draft() {
  name=$1 existing=$2 list_misses=$3 failed=$4 error=$5 want=$6 reads=$7 sleeps=$8 message=${9:-}
  state=$tmp/new-draft-$name
  mkdir -p "$state"
  : >"$state/sleeps"
  echo 0 >"$state/assets"
  echo 0 >"$state/lists"
  status=0
  PATH="$tmp/new-draft-bin:$PATH" TEST_STATE="$state" TEST_EXISTING="$existing" TEST_LIST_MISSES="$list_misses" \
    TEST_FAILURES="$failed" TEST_ERROR="$error" \
    GITHUB_REPOSITORY=example/brandy-agent GITHUB_ACTIONS=true GITHUB_REF_TYPE=tag GITHUB_REF_NAME="$tag" \
    GITHUB_SHA=verified-commit BRANDY_AGENT_VERSION="$v" \
    sh "$tmp/upload/scripts/release.sh" upload parts >"$state/log" 2>&1 || status=$?
  ok=1
  if [ "$want" = pass ]; then
    [ "$status" -eq 0 ] || ok=0
    [ "$(grep -c -- '-X POST' "$state/calls")" -eq 1 ] || ok=0
  else
    [ "$status" -ne 0 ] || ok=0
    grep -Fq "$message" "$state/log" || ok=0
    ! grep -q -- '-X POST' "$state/calls" || ok=0
  fi
  [ "$(cat "$state/assets")" = "$reads" ] || ok=0
  [ "$(tr '\n' ' ' <"$state/sleeps")" = "$sleeps" ] || ok=0
  if [ "$ok" -eq 1 ]; then
    echo "ok   upload-new-draft-$name"
  else
    echo "not ok   upload-new-draft-$name (exit $status)" >&2
    cat "$state/log" >&2
    failures=$((failures + 1))
  fi
}

expect_new_draft 404-then-visible 0 0 2 'Not Found (HTTP 404)' pass 3 '1 2 '
expect_new_draft 404-persists 0 0 9 'Not Found (HTTP 404)' fail 5 '1 2 4 8 ' \
  'could not inspect draft assets'
expect_new_draft 500 0 0 1 'Server Error (HTTP 500)' fail 1 '' 'could not inspect draft assets'
expect_new_draft existing-404 1 0 1 'Not Found (HTTP 404)' fail 1 '' 'could not inspect draft assets'
# The releases list answers 200 before it includes the new draft.
expect_new_draft list-empty-then-visible 0 1 0 '' pass 1 '1 '
expect_new_draft list-stays-empty 0 9 0 '' fail 0 '1 2 4 8 ' \
  'could not resolve the new draft'

if sh "$root/scripts/release.sh" publish "$v-rc.1" </dev/null >"$tmp/publish-rc.log" 2>&1 ||
  ! grep -Fq "$v-rc.1 is a release candidate" "$tmp/publish-rc.log"; then
  echo 'not ok   publish refuses a release candidate' >&2
  cat "$tmp/publish-rc.log" >&2
  failures=$((failures + 1))
else
  echo 'ok   publish refuses a release candidate'
fi

if BRANDY_AGENT_VERSION="$v+build.1" sh "$root/scripts/release.sh" build >"$tmp/build-metadata.log" 2>&1 ||
  ! grep -Fq "without build metadata (got '$v+build.1')" "$tmp/build-metadata.log"; then
  echo 'not ok   versions with build metadata are rejected' >&2
  cat "$tmp/build-metadata.log" >&2
  failures=$((failures + 1))
else
  echo 'ok   versions with build metadata are rejected'
fi

# The suggested version skips release candidate tags.
mkdir -p "$tmp/suggest/scripts"
cp "$root/scripts/release.sh" "$tmp/suggest/scripts/release.sh"
printf '%s\n' "$v" >"$tmp/suggest/VERSION"
git -C "$tmp/suggest" init -q
git -C "$tmp/suggest" -c user.name=fixture -c user.email=fixture@example.com \
  commit -q --allow-empty -m fixture
expect_suggested() {
  name=$1 suggested=$2
  if (unset BRANDY_AGENT_VERSION; sh "$tmp/suggest/scripts/release.sh" publish </dev/null) \
    >"$tmp/suggest.log" 2>&1 ||
    ! grep -Fq "set BRANDY_AGENT_VERSION (suggested: $suggested)" "$tmp/suggest.log"; then
    echo "not ok   $name" >&2
    cat "$tmp/suggest.log" >&2
    failures=$((failures + 1))
  else
    echo "ok   $name"
  fi
}
git -C "$tmp/suggest" tag "v$v-rc.2"
expect_suggested suggest-before-first-release "$v"
git -C "$tmp/suggest" tag "v$v"
git -C "$tmp/suggest" tag "v1.2.4-rc.1"
expect_suggested suggest-after-release 1.2.4

if [ "$failures" -gt 0 ]; then
  echo "test-release-verify: $failures case(s) failed" >&2
  exit 1
fi
echo "test-release-verify: all cases passed"
