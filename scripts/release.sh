#!/bin/sh
# Publish a release end to end, verify a release's assets, or build installers
# locally.
#
# publish: suggest the next version (or take one), run the full
# check, generate the CHANGELOG section from the commits since the last tag,
# commit, tag, push, wait for the Release workflow, verify the draft assets,
# and publish the release with that CHANGELOG section as the notes.
# BRANDY_AGENT_VERSION skips the prompt; without a terminal it is required.
#
# verify: run the draft asset checks against the release for a version and
# change nothing.
#
# web builds the frontend and collects dependency notices. package has mygo
# assemble and sign packages from that output, running no npm code, so the
# Release workflow gives the update key only to package. build runs both.
# Signing, notarization, and update archives are opt-in.
set -eu

cd "$(dirname "$0")/.."

# Written by web, packaged by package (through mygo.config.ts).
release_notices=.cache/release-notices/THIRD_PARTY_NOTICES.md

usage() {
  cat <<'EOF'
Usage: scripts/release.sh publish [version]
       scripts/release.sh verify [version]
       scripts/release.sh build [mygo build flags]
       scripts/release.sh web
       scripts/release.sh package [mygo build flags]
       scripts/release.sh upload <verified-artifacts-directory>  # tagged CI only

publish commits and pushes the selected version, waits for the Release
workflow, verifies its draft, then publishes.
verify checks an existing draft without changing it.
build writes packages locally; it cannot upload. It runs web, then package.
web builds the frontend and writes the third-party notices.
package builds and signs packages from web's output without running npm code.
upload assembles and uploads verified assets to a draft in tagged GitHub Actions.
Set BRANDY_AGENT_VERSION for non-interactive use.
EOF
}

fail() {
  printf 'release: %s\n' "$*" >&2
  exit 1
}

# Final release tags, newest first. Release candidates (v0.1.0-rc.2) are
# not releases: the next version and the changelog range ignore them.
final_tags() {
  git tag --list 'v[0-9]*' --sort=-v:refname | grep -E '^v[0-9]+\.[0-9]+\.[0-9]+$' || true
}

latest_tag() {
  final_tags | sed -n '1p'
}

suggest_version() {
  latest=$(latest_tag)
  if [ -n "$latest" ]; then
    core=${latest#v}
    major=${core%%.*}
    rest=${core#*.}
    minor=${rest%%.*}
    patch=${rest#*.}
    case "$patch" in
      ''|*[!0-9]*) patch=0 ;;
    esac
    printf '%s.%s.%s\n' "$major" "$minor" "$((patch + 1))"
    return
  fi
  cat VERSION
}

resolve_version() {
  suggested=$(suggest_version)
  if [ -z "${BRANDY_AGENT_VERSION:-}" ]; then
    if [ -t 0 ]; then
      latest=$(latest_tag)
      if [ -n "$latest" ]; then
        printf 'release: latest tag %s; suggested next version %s\n' "$latest" "$suggested"
      else
        printf 'release: suggested version %s\n' "$suggested"
      fi
      printf 'Version [%s] (Enter accepts, or type another version): ' "$suggested"
      IFS= read -r entered || entered=""
      BRANDY_AGENT_VERSION=${entered:-$suggested}
    else
      fail "set BRANDY_AGENT_VERSION (suggested: $suggested)"
    fi
  fi
  BRANDY_AGENT_VERSION=${BRANDY_AGENT_VERSION#v}
  # Build metadata (+...) is not accepted: release tags are vX.Y.Z or vX.Y.Z-pre.
  if ! printf '%s\n' "$BRANDY_AGENT_VERSION" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$'; then
    fail "version must look like 0.0.1 or 0.0.1-rc.1, without build metadata (got '$BRANDY_AGENT_VERSION')"
  fi
  if [ "$mode" = "publish" ]; then
    echo "release: version $BRANDY_AGENT_VERSION (suggested $suggested)"
  fi
  export BRANDY_AGENT_VERSION
}

web_release() {
  echo "release: building the frontend and collecting third-party notices"
  bun run build:web
  sh scripts/check-crash-probe.sh
  bun scripts/release-licenses.ts "$release_notices"
}

package_release() {
  if [ -n "${MYGO_UPDATER_PRIVATE_KEY_FILE:-}" ]; then
    if [ ! -f "$MYGO_UPDATER_PRIVATE_KEY_FILE" ]; then
      fail "MYGO_UPDATER_PRIVATE_KEY_FILE not found"
    fi
    MYGO_UPDATER_PRIVATE_KEY=$(cat "$MYGO_UPDATER_PRIVATE_KEY_FILE")
    export MYGO_UPDATER_PRIVATE_KEY
  fi

  if [ -n "${BRANDY_AGENT_UPDATE_PUBLIC_KEY:-}" ] &&
    [ -z "${BRANDY_AGENT_UPDATE_URL:-}" ] &&
    [ -z "${BRANDY_AGENT_UPDATE_GITHUB:-}" ]; then
    fail "set BRANDY_AGENT_UPDATE_URL or BRANDY_AGENT_UPDATE_GITHUB with the public key"
  fi

  if [ -n "${MACOS_NOTARY_PROFILE:-}" ] && [ -z "${MACOS_SIGNING_IDENTITY:-}" ]; then
    fail "notarization requires MACOS_SIGNING_IDENTITY"
  fi

  if [ -z "${MACOS_SIGNING_IDENTITY:-}" ]; then
    echo "release: MACOS_SIGNING_IDENTITY is unset; the app will be ad-hoc signed" >&2
  elif [ -z "${MACOS_NOTARY_PROFILE:-}" ]; then
    echo "release: signed but not notarized; set MACOS_NOTARY_PROFILE to notarize" >&2
  fi

  if [ -z "${MYGO_UPDATER_PRIVATE_KEY:-}" ]; then
    echo "release: no updater private key; update archives will be skipped" >&2
  fi

  # mygo signs the CHANGELOG section of the exact version into the update
  # manifests. A prerelease has no section of its own: it ships the notes of
  # the version it leads to.
  case "$BRANDY_AGENT_VERSION" in
    *-*)
      BRANDY_AGENT_UPDATE_CHANGELOG=.cache/release-notes/CHANGELOG.md
      export BRANDY_AGENT_UPDATE_CHANGELOG
      bun scripts/release-notes.ts "$BRANDY_AGENT_VERSION" CHANGELOG.md "$BRANDY_AGENT_UPDATE_CHANGELOG"
      echo "release: update notes for $BRANDY_AGENT_VERSION come from its base version in CHANGELOG.md"
      ;;
    *) unset BRANDY_AGENT_UPDATE_CHANGELOG ;;
  esac

  [ -d frontend/dist ] && [ -f "$release_notices" ] ||
    fail "no frontend build or notices; run 'scripts/release.sh web' first"
  BRANDY_AGENT_RELEASE_NOTICES=$release_notices
  export BRANDY_AGENT_RELEASE_NOTICES

  echo "release: building $BRANDY_AGENT_VERSION"
  exec go tool mygo build -skip-build-command "$@"
}

# api <gh api arguments>: `gh api`, except right after upload created the
# draft. GitHub can answer 404 for a release created moments ago, so then a
# 404 is retried after 1, 2, 4, and 8 seconds (5 attempts, 15 s in all).
# Any other failure, and a 404 for a draft that already existed, fails at
# once. gh reports the status as "HTTP 404" on stderr and exits 1; stderr is
# matched because --include would mix headers into the --jq and --paginate
# output that callers parse.
new_draft=0
api() {
  [ "$new_draft" -eq 1 ] || {
    gh api "$@"
    return
  }
  api_tmp=$(mktemp -d) || return 1
  for delay in 1 2 4 8 -; do
    if gh api "$@" >"$api_tmp/out" 2>"$api_tmp/err"; then
      cat "$api_tmp/out"
      rm -rf "$api_tmp"
      return 0
    fi
    if [ "$delay" = - ] || ! grep -q 'HTTP 404' "$api_tmp/err"; then
      cat "$api_tmp/err" >&2
      rm -rf "$api_tmp"
      return 1
    fi
    echo "release: new draft not visible yet (HTTP 404); retrying in ${delay}s" >&2
    sleep "$delay"
  done
}

need() {
  command -v "$1" >/dev/null 2>&1 || fail "$1 is required"
}

upload_release() {
  [ "${GITHUB_ACTIONS:-}" = true ] && [ "${GITHUB_REF_TYPE:-}" = tag ] ||
    fail "upload requires a tagged GitHub Actions run"
  [ "$#" -eq 1 ] || fail "upload requires one verified artifacts directory"
  repo=${GITHUB_REPOSITORY:-}
  printf '%s\n' "$repo" | grep -Eq '^[A-Za-z0-9][A-Za-z0-9-]*/brandy-agent$' ||
    fail "upload requires the brandy-agent repository"
  tag=v$BRANDY_AGENT_VERSION
  [ "${GITHUB_REF_NAME:-}" = "$tag" ] || fail "release version does not match the workflow tag"

  output=.cache/release-upload
  bun scripts/release-bundles.ts assemble "$1" "$output"

  require_current_tag "$tag" "${GITHUB_SHA:?missing workflow commit}"
  rel_id=$(release_id "$tag") || fail "could not check existing releases"
  if [ -z "$rel_id" ]; then
    gh release create "$tag" --repo "$repo" --verify-tag --draft --title "$tag" --notes ''
    new_draft=1
    # The releases list can answer before it includes the new draft; wait
    # on the same schedule as api instead of building a URL from no ID.
    for delay in 1 2 4 8 -; do
      rel_id=$(release_id "$tag") || fail "could not resolve the new draft"
      [ -z "$rel_id" ] && [ "$delay" != - ] || break
      echo "release: new draft not listed yet; retrying in ${delay}s" >&2
      sleep "$delay"
    done
    [ -n "$rel_id" ] || fail "could not resolve the new draft"
  fi
  existing=$(api --paginate "repos/$repo/releases/$rel_id/assets?per_page=100" \
    --jq '.[] | "\(.name) \(.digest // "-")"') || fail "could not inspect draft assets"
  require_draft "$rel_id" "$tag"
  for file in "$output"/*; do
    name=${file##*/}
    uploaded=$(printf '%s\n' "$existing" | awk -v n="$name" '$1 == n { print $2 }')
    if [ -n "$uploaded" ]; then
      hash=$(shasum -a 256 "$file" | cut -d' ' -f1)
      [ "$uploaded" = "sha256:$hash" ] || fail "draft already contains different bytes for $name"
      continue
    fi
    gh api --hostname github.com -X POST -H 'Content-Type: application/octet-stream' \
      --input "$file" -f "name=$name" "https://uploads.github.com/repos/$repo/releases/$rel_id/assets" >/dev/null
  done
}

release_notes_header() {
  sed -e "s/__VERSION__/$BRANDY_AGENT_VERSION/g" -e "s/APP_VERSION/$BRANDY_AGENT_VERSION/g" -e "s|__REPO__|$repo|g" scripts/release-notes-header.md
}

changelog_section() {
  notes=$1
  release_notes_header >"$notes"
  printf '\n' >>"$notes"
  awk -v v="$BRANDY_AGENT_VERSION" '
    $0 ~ "^## " v "([ (]|$)" { inside = 1; next }
    inside && /^## / { exit }
    inside { print }
  ' CHANGELOG.md | awk '
    NF { started = 1; while (blanks > 0) { print ""; blanks-- } print; next }
    started { blanks++ }
  ' >>"$notes"
  [ -s "$notes" ] || fail "CHANGELOG.md has no $BRANDY_AGENT_VERSION section"
  previous=$(final_tags | grep -vx "v$BRANDY_AGENT_VERSION" | sed -n '1p')
  if [ -n "$previous" ]; then
    printf '\nFull Changelog: https://github.com/%s/compare/%s...v%s\n' "$repo" "$previous" "$BRANDY_AGENT_VERSION" >>"$notes"
  fi
}

check_changelog_translation() {
  grep -Eq "^## ${BRANDY_AGENT_VERSION}([ (（]|$)" CHANGELOG.zh.md ||
    fail "CHANGELOG.zh.md has no $BRANDY_AGENT_VERSION section; add the Chinese section before release"
}

generate_changelog() {
  if grep -Eq "^## ${BRANDY_AGENT_VERSION}([ (]|$)" CHANGELOG.md; then
    echo "release: CHANGELOG.md already has a $BRANDY_AGENT_VERSION section"
    return
  fi
  [ "$(sed -n '1p' CHANGELOG.md)" = "# Changelog" ] ||
    fail "CHANGELOG.md must start with '# Changelog'"

  previous=$(latest_tag)
  if [ -n "$previous" ]; then
    range="$previous..HEAD"
  else
    range="HEAD"
  fi
  entries=$(git log --no-merges --reverse --pretty=format:'- %s' "$range" |
    grep -Ev '^- (Prepare|Record) [0-9]+\.[0-9]+\.[0-9]+ (release|publication)$' |
    grep -Ev '^- chore\(release\): prepare [0-9]+\.[0-9]+\.[0-9]+$' |
    awk '!seen[$0]++' || true)
  [ -n "$entries" ] || fail "no commits to describe since ${previous:-the first commit}"

  section=$(mktemp)
  {
    printf '## %s (%s)\n\n' "$BRANDY_AGENT_VERSION" "$(date +%F)"
    printf '%s\n\n' "$entries"
  } >"$section"

  tmp=$(mktemp)
  {
    sed -n '1p' CHANGELOG.md
    printf '\n'
    cat "$section"
    sed -n '2,$p' CHANGELOG.md | sed '/./,$!d'
  } >"$tmp"
  mv "$tmp" CHANGELOG.md

  echo "release: generated the $BRANDY_AGENT_VERSION section in CHANGELOG.md from $range:"
  cat "$section"
  rm -f "$section"
}

# A run counts only when it built the commit the tag points to.
tag_run_id() {
  sha=$(git rev-parse "$1^{commit}")
  gh run list --workflow release.yml --limit 30 \
    --json databaseId,headBranch,headSha \
    --jq "[.[] | select(.headBranch == \"$1\" and .headSha == \"$sha\")][0].databaseId // empty"
}

# Drafts are not always discoverable by tag; the releases list still returns
# them while the tag association is being finalized.
release_id() {
  ids=$(api --paginate "repos/$repo/releases?per_page=100" \
    --jq ".[] | select(.tag_name == \"$1\") | .id") || return 1
  case "$ids" in
    ''|*[!0-9]*) [ -z "$ids" ] || fail "multiple or invalid release IDs for $1" ;;
  esac
  printf '%s\n' "$ids"
}

require_current_tag() {
  ref=$(gh api "repos/$repo/git/ref/tags/$1" --jq '.object.type + " " + .object.sha') ||
    fail "could not verify remote tag $1"
  if [ "${ref%% *}" = tag ]; then
    ref=$(gh api "repos/$repo/git/tags/${ref#* }" --jq '.object.type + " " + .object.sha') ||
      fail "could not resolve annotated tag $1"
  fi
  [ "$ref" = "commit $2" ] || fail "remote tag $1 no longer points to the verified commit"
}

require_draft() {
  case "$1" in ''|*[!0-9]*) fail "no valid draft ID for $2" ;; esac
  state=$(api "repos/$repo/releases/$1" --jq '"\(.tag_name) \(.draft)"') ||
    fail "could not verify draft $2"
  [ "$state" = "$2 true" ] || fail "refusing to change a published or replaced release"
}

wait_for_run() {
  tag=$1
  run_id=$(tag_run_id "$tag")
  # The tag push starts the workflow; wait for it instead of starting a second run.
  if [ -z "$run_id" ]; then
    i=0
    while [ -z "$run_id" ] && [ "$i" -lt 12 ]; do
      sleep 5
      run_id=$(tag_run_id "$tag")
      i=$((i + 1))
    done
  fi
  [ -n "$run_id" ] ||
    fail "no Release workflow run for $tag at $(git rev-parse "$tag^{commit}"); start it with: gh workflow run release.yml --ref $tag"
  conclusion=$(gh run view "$run_id" --json conclusion --jq '.conclusion // ""')
  if [ "$conclusion" = "failure" ] || [ "$conclusion" = "cancelled" ] || [ "$conclusion" = "timed_out" ]; then
    echo "release: retrying failed workflow run $run_id"
    gh run rerun "$run_id" --failed >/dev/null
  fi
  echo "release: waiting for workflow run $run_id"
  gh run watch "$run_id" --exit-status --interval 10 >/dev/null || fail "Release workflow $run_id failed"
}

# The asset names the release notes link to, with the version filled in,
# plus SHA256SUMS and the update manifests.
required_assets() {
  grep -oE 'releases/(download/v__VERSION__|latest/download)/[^)[:space:]]+' \
    scripts/release-notes-header.md | sed -e 's|.*/||' -e "s/__VERSION__/$1/g"
  printf '%s\n' \
    SHA256SUMS \
    "brandy-agent-$1-darwin-arm64.tar.gz" \
    "brandy-agent-$1-darwin-amd64.tar.gz" \
    "brandy-agent-$1-windows-arm64.tar.gz" \
    "brandy-agent-$1-windows-amd64.tar.gz" \
    update-darwin-arm64.json \
    update-darwin-amd64.json \
    update-linux-arm64.json \
    update-linux-amd64.json \
    update-windows-arm64.json \
    update-windows-amd64.json
}

# Read-only. Reads the release through the API and downloads only SHA256SUMS
# and the update-*.json manifests (small text assets), never the packages.
# The API reports each asset's sha256 digest, so the packages need no download.
verify_assets() {
  tag=$1
  v=$2
  rel_id=${3:-$(release_id "$tag")}
  [ -n "$rel_id" ] || fail "release $tag not found"

  work=$(mktemp -d)
  trap 'rm -rf "$work"' EXIT
  # One line per asset: name, id, digest ("-" when the API has none).
  gh api "repos/$repo/releases/$rel_id" \
    --jq '.assets[] | "\(.name) \(.id) \(.digest // "-")"' >"$work/assets" ||
    fail "could not read release $tag"
  cut -d' ' -f1 "$work/assets" >"$work/names"

  if grep -q '\.delta$' "$work/names"; then
    fail "draft $tag has delta assets; keep updates.deltas at 0"
  fi

  required_assets "$v" | awk '!seen[$0]++' >"$work/required"
  grep -q '^brandy-agent' "$work/required" ||
    fail "scripts/release-notes-header.md links no release assets"
  while IFS= read -r asset; do
    grep -Fqx "$asset" "$work/names" || fail "draft $tag is missing $asset"
  done <"$work/required"

  gh api -H "Accept: application/octet-stream" \
    "repos/$repo/releases/assets/$(asset_field SHA256SUMS 2 "$work/assets")" >"$work/SHA256SUMS" ||
    fail "could not download SHA256SUMS from draft $tag"
  [ -s "$work/SHA256SUMS" ] || fail "SHA256SUMS in draft $tag is empty"
  : >"$work/summed"
  while read -r hash name || [ -n "$hash" ]; do
    [ -n "$hash" ] || continue
    name=${name#\*}
    digest=$(asset_field "$name" 3 "$work/assets")
    [ -n "$digest" ] || fail "SHA256SUMS lists $name, which is not in draft $tag"
    case "$digest" in
      sha256:*) ;;
      *) fail "draft asset has no digest: $name" ;;
    esac
    [ "$digest" = "sha256:$hash" ] ||
      fail "digest mismatch for $name: SHA256SUMS has $hash, draft has ${digest#sha256:}"
    printf '%s\n' "$name" >>"$work/summed"
  done <"$work/SHA256SUMS"
  missing=$(awk '$0 != "SHA256SUMS"' "$work/names" |
    while IFS= read -r asset; do
      grep -Fqx "$asset" "$work/summed" || printf '%s ' "$asset"
    done)
  [ -z "$missing" ] || fail "SHA256SUMS does not cover: $missing"

  prefix="https://github.com/$repo/releases/download/$tag/"
  grep '^update-.*\.json$' "$work/names" >"$work/manifests" || true
  while IFS= read -r manifest; do
    gh api -H "Accept: application/octet-stream" \
      "repos/$repo/releases/assets/$(asset_field "$manifest" 2 "$work/assets")" \
      --jq '(.version // ""), (.url // "")' >"$work/manifest" ||
      fail "could not read $manifest from draft $tag"
    manifest_version=$(sed -n '1p' "$work/manifest")
    manifest_url=$(sed -n '2p' "$work/manifest")
    [ "$manifest_version" = "$v" ] ||
      fail "$manifest has version '$manifest_version', expected $v"
    case "$manifest_url" in
      "$prefix"?*) ;;
      *) fail "$manifest points at '$manifest_url', not at an asset under $prefix" ;;
    esac
    target=${manifest_url#"$prefix"}
    platform=${manifest#update-}
    platform=${platform%.json}
    [ "$target" = "brandy-agent-$v-$platform.tar.gz" ] ||
      fail "$manifest points at $target, not the $platform update archive"
    grep -Fqx "$target" "$work/names" ||
      fail "$manifest points at $target, which is not in draft $tag"
  done <"$work/manifests"

  rm -rf "$work"
  trap - EXIT
}

# asset_field <name> <field> <assets file>: field 2 is the id, 3 the digest.
asset_field() {
  awk -v n="$1" -v f="$2" '$1 == n { print $f; exit }' "$3"
}

verify_release() {
  need gh
  repo=$(gh repo view --json nameWithOwner --jq .nameWithOwner)
  verify_assets "v$BRANDY_AGENT_VERSION" "$BRANDY_AGENT_VERSION"
  echo "release: v$BRANDY_AGENT_VERSION assets verified in $repo"
}

publish_target() {
  repo=${BRANDY_AGENT_RELEASE_REPO:-}
  if ! printf '%s\n' "$repo" | grep -Eq '^[A-Za-z0-9][A-Za-z0-9-]*/brandy-agent$'; then
    fail "set BRANDY_AGENT_RELEASE_REPO to the intended OWNER/brandy-agent"
  fi
  expected_actor=${BRANDY_AGENT_RELEASE_ACTOR:-}
  [ -n "$expected_actor" ] || fail "set BRANDY_AGENT_RELEASE_ACTOR to the intended GitHub login"
  actual_actor=$(gh api --hostname github.com user --jq .login) || fail "gh is not authenticated"
  [ "$actual_actor" = "$expected_actor" ] || fail "gh login does not match BRANDY_AGENT_RELEASE_ACTOR"

  expected_url="git@github.com:$repo.git"
  fetch_url=$(git remote get-url --all origin) || fail "origin is not configured"
  push_url=$(git remote get-url --push --all origin) || fail "origin has no push URL"
  [ "$fetch_url" = "$expected_url" ] && [ "$push_url" = "$expected_url" ] ||
    fail "origin fetch and push must both use $expected_url"

  GH_HOST=github.com
  GH_REPO=$repo
  export GH_HOST GH_REPO
  actual_repo=$(gh repo view "$repo" --json nameWithOwner --jq .nameWithOwner) ||
    fail "could not verify release repository on GitHub"
  [ "$actual_repo" = "$repo" ] || fail "GitHub repository does not match BRANDY_AGENT_RELEASE_REPO"
}

publish_release() {
  case "$BRANDY_AGENT_VERSION" in
    *-*) fail "$BRANDY_AGENT_VERSION is a release candidate: push its tag to build a draft, then publish the final version" ;;
  esac
  need git
  need gh
  need bun
  publish_target

  branch=$(git rev-parse --abbrev-ref HEAD)
  [ "$branch" = "main" ] || fail "publish from main (current branch: $branch)"
  unexpected=$(git status --porcelain | grep -Ev '^( M|M |MM) CHANGELOG\.zh\.md$' || true)
  [ -z "$unexpected" ] || fail "working tree has changes outside CHANGELOG.zh.md; commit or stash them first"

  git fetch origin main --tags >/dev/null
  if ! git merge-base --is-ancestor origin/main HEAD; then
    if git merge-base --is-ancestor HEAD origin/main; then
      git merge --ff-only origin/main >/dev/null
    else
      fail "main and origin/main diverged"
    fi
  fi

  tag=v$BRANDY_AGENT_VERSION
  resume=0
  if git rev-parse -q --verify "refs/tags/$tag" >/dev/null; then
    [ "$(git rev-parse "$tag^{commit}")" = "$(git rev-parse HEAD)" ] ||
      fail "tag $tag exists on another commit; delete it or pick another version"
    resume=1
    echo "release: resuming $tag from $tag"
  fi

  if [ "$resume" -eq 0 ]; then
    check_changelog_translation
    echo "release: installing dependencies"
    bun install --frozen-lockfile
    echo "release: running the full check"
    bun run check

    generate_changelog

    printf '%s\n' "$BRANDY_AGENT_VERSION" >VERSION
    git add CHANGELOG.md CHANGELOG.zh.md VERSION
    if ! git diff --cached --quiet; then
      git commit -m "chore(release): prepare $BRANDY_AGENT_VERSION" >/dev/null
    fi
    [ "$(git status --porcelain)" = "" ] || fail "release preparation left uncommitted changes"

    publish_target
    git push origin main
    git tag "$tag"
    git push origin "$tag"
    echo "release: pushed $tag"
  else
    check_changelog_translation
  fi

  rel_id=$(release_id "$tag")
  if [ -n "$rel_id" ] && [ "$(gh api "repos/$repo/releases/$rel_id" --jq '.draft')" = "false" ]; then
    echo "release: $tag is already published: $(gh api "repos/$repo/releases/$rel_id" --jq '.html_url')"
    return
  fi

  wait_for_run "$tag"
  rel_id=$(release_id "$tag")
  verify_assets "$tag" "$BRANDY_AGENT_VERSION" "$rel_id"

  notes=$(mktemp)
  trap 'rm -f "$notes"' EXIT
  changelog_section "$notes"

  require_current_tag "$tag" "$(git rev-parse "$tag^{commit}")"
  require_draft "$rel_id" "$tag"
  echo "release: publishing $tag"
  gh api -X PATCH "repos/$repo/releases/$rel_id" \
    -F draft=false \
    -F make_latest=true \
    -f name="brandy $BRANDY_AGENT_VERSION" \
    -f body="$(cat "$notes")" >/dev/null

  draft=$(gh api "repos/$repo/releases/$rel_id" --jq '.draft')
  latest=$(gh release list --limit 1 --json tagName,isLatest --jq '.[0] | select(.isLatest) | .tagName')
  published=$(gh api "repos/$repo/releases/$rel_id" --jq '.published_at')
  url=$(gh api "repos/$repo/releases/$rel_id" --jq '.html_url')
  [ "$draft" = "false" ] || fail "$tag is still a draft"
  [ "$latest" = "$tag" ] || fail "$tag is not the latest release"
  [ -n "$published" ] && [ "$published" != "null" ] || fail "$tag has no publication time"
  echo "release: published $tag: $url"
}

mode=${1:-}
case "$mode" in
  build|package)
    shift
    BRANDY_AGENT_VERSION=${BRANDY_AGENT_VERSION:-$(cat VERSION)}
    for arg do
      case "$arg" in
        -upload|--upload|-upload=*|--upload=*) fail "use the explicit upload action in tagged CI" ;;
      esac
    done
    resolve_version
    if [ "$mode" = build ]; then web_release; fi
    package_release "$@"
    ;;
  web)
    shift
    [ "$#" -eq 0 ] || fail "web takes no arguments"
    web_release
    ;;
  upload)
    shift
    [ "${GITHUB_ACTIONS:-}" = true ] && [ "${GITHUB_REF_TYPE:-}" = tag ] ||
      fail "upload requires a tagged GitHub Actions run"
    resolve_version
    upload_release "$@"
    ;;
  publish|verify)
    shift
    [ "$#" -le 1 ] || fail "expected at most one version argument"
    if [ "$#" -eq 1 ]; then BRANDY_AGENT_VERSION=$1; fi
    resolve_version
    if [ "$mode" = verify ]; then verify_release; else publish_release; fi
    ;;
  ''|-h|--help)
    usage
    ;;
  *)
    fail "choose build, web, package, verify, publish, or upload"
    ;;
esac
