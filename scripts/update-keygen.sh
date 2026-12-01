#!/bin/sh
# Generate the Ed25519 key pair used to sign updates. The secret key is kept
# outside the repository; only its public counterpart belongs in CI/config.
set -eu

cd "$(dirname "$0")/.."
if [ "$#" -ne 1 ]; then
  printf 'Usage: scripts/update-keygen.sh /absolute/path/to/new-key-directory\n' >&2
  exit 2
fi
case "$1" in
  /*) dest=$1 ;;
  *) printf 'The key directory must be an absolute path.\n' >&2; exit 2 ;;
esac

mkdir -m 700 "$dest"
chmod 700 "$dest"
(umask 077 && go tool mygo keygen -o "$dest")

printf '\nUpdate keys written to %s\n' "$dest"
printf 'Set BRANDY_AGENT_UPDATE_PUBLIC_KEY from the .pub file and put the .key file\n'
printf 'in the CI secret MYGO_UPDATER_PRIVATE_KEY (or a password manager).\n'
