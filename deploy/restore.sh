#!/bin/sh
# Replaces all data with a backup. The current data is saved first, and the server starts
# again even when the backup is refused.
set -eu
file=$(realpath -- "${1:?usage: ./restore.sh infraplot-....ipbak}")
[ -r "$file" ] || { echo "Cannot read $file" >&2; exit 1; }
cd "$(dirname "$0")"

docker compose stop app
trap 'docker compose run --rm -T --no-deps --entrypoint rm app -f /backups/incoming || true; docker compose up -d --wait' EXIT
docker compose run --rm -T --no-deps --entrypoint sh app -c 'umask 077; cat > /backups/incoming' < "$file"
docker compose run --rm -T app restore /backups/incoming
