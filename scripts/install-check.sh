#!/bin/sh
# Installs a staged Debian or rpm package with the system package manager,
# checks what it installed, and removes it again. It runs as root on a fresh
# ubuntu:24.04 (deb) or fedora:45 (rpm) container and never launches the app.
#
#   scripts/install-check.sh deb|rpm <staged packages directory> <version> amd64|arm64
#
# Checks: the package installs with its declared dependencies; the files
# under /opt/brandy-agent equal the update archive's application files,
# byte for byte and with the same executable bits; the desktop entry and
# icons are in place and the entry validates; the binary links no missing
# library; removing the package leaves none of its files.
set -eu

fail() {
  printf 'install-check: %s\n' "$*" >&2
  exit 1
}

[ "$#" -eq 4 ] || fail "usage: install-check.sh deb|rpm <packages> <version> amd64|arm64"
kind=$1 version=$3 arch=$4
# Absolute: apt-get and dnf read a bare relative name as a package name.
packages=$(cd "$2" && pwd)
case "$arch" in
  amd64) rpm_arch=x86_64 ;;
  arm64) rpm_arch=aarch64 ;;
  *) fail "unknown architecture $arch" ;;
esac

app=/opt/brandy-agent
system_files="/usr/share/applications/brandy-agent.desktop
/usr/share/icons/hicolor/256x256/apps/brandy-agent.png
/usr/share/icons/hicolor/512x512/apps/brandy-agent.png"

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

# One "<sha256> <x|-> <path>" line per regular file under $1, sorted by path;
# x marks a file with an executable bit.
listing() {
  (
    cd "$1"
    find . -type f | sed 's|^\./||' | LC_ALL=C sort | while IFS= read -r file; do
      if [ -n "$(find "$file" -perm /111)" ]; then x=x; else x=-; fi
      printf '%s %s %s\n' "$(sha256sum "$file" | cut -d' ' -f1)" "$x" "$file"
    done
  )
}

started=$(date +%s)
case "$kind" in
  deb)
    package="$packages/brandy-agent_${version}_${arch}.deb"
    [ -f "$package" ] || fail "missing $package"
    apt-get update -qq
    # Only the declared Depends: no recommended packages fill in for them.
    DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends \
      "$package" desktop-file-utils findutils tar gzip diffutils
    ;;
  rpm)
    package="$packages/brandy-agent-$version-1.$rpm_arch.rpm"
    [ -f "$package" ] || fail "missing $package"
    dnf install -y -q --setopt=install_weak_deps=False \
      "$package" desktop-file-utils findutils tar gzip diffutils
    ;;
  *) fail "unknown package kind $kind" ;;
esac
printf 'install-check: installed %s and its dependencies in %ss\n' "${package##*/}" "$(($(date +%s) - started))"

archive="$packages/brandy-agent-$version-linux-$arch.tar.gz"
mkdir "$work/archive"
tar -xzf "$archive" -C "$work/archive"
# The archive's top-level desktop entry and icon go under /usr/share instead.
listing "$work/archive" | grep -Ev ' brandy-agent\.(desktop|png)$' >"$work/expected"
listing "$app" >"$work/installed"
diff -u "$work/expected" "$work/installed" || fail "$app differs from $archive"

printf '%s\n' "$system_files" | while IFS= read -r file; do
  [ -f "$file" ] || fail "missing $file"
done
desktop-file-validate /usr/share/applications/brandy-agent.desktop

ldd "$app/brandy-agent" >"$work/ldd"
if grep 'not found' "$work/ldd"; then
  fail "$app/brandy-agent links libraries the package dependencies do not install"
fi

case "$kind" in
  deb)
    dpkg-query -W -f='${Package} ${Version}\n' brandy-agent
    DEBIAN_FRONTEND=noninteractive apt-get purge -y -qq brandy-agent
    ;;
  rpm)
    rpm -q brandy-agent
    rpm -V brandy-agent || fail "rpm -V found installed files that differ from the package"
    dnf remove -y -q brandy-agent
    ;;
esac

[ ! -e "$app" ] || fail "$app is left after removal"
printf '%s\n' "$system_files" | while IFS= read -r file; do
  [ ! -e "$file" ] || fail "$file is left after removal"
done
echo "install-check: $kind $arch installed, checked, and removed"
