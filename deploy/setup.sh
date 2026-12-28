#!/bin/sh
# Creates .env and the two keys. Existing files and values are never replaced.
set -eu
cd "$(dirname "$0")"
random() { od -An -N32 -tx1 /dev/urandom | tr -d ' \n'; }

if [ ! -e .env ]; then
    domain=${1:?usage: ./setup.sh infraplot.example.internal}
    (umask 077; printf 'INFRAPLOT_DOMAIN=%s\nPOSTGRES_PASSWORD=%s\n' "$domain" "$(random)" > .env)
    echo "Created .env"
elif grep -q '^POSTGRES_PASSWORD=$' .env; then
    # .env copied from .example.env.
    sed -i "s/^POSTGRES_PASSWORD=$/POSTGRES_PASSWORD=$(random)/" .env
    echo "Set POSTGRES_PASSWORD in .env"
fi

# The folder is private; the files must stay readable for the container's own user.
mkdir -p secrets && chmod 700 secrets
created=
for name in infraplot backup; do
    if [ ! -e "secrets/$name.key" ]; then
        random > "secrets/$name.key" && chmod 644 "secrets/$name.key"
        echo "Created secrets/$name.key"
        created=1
    fi
done
if [ -n "$created" ]; then
    echo "Copy both keys somewhere safe, away from this server and from the backups."
    echo "Without them, backups and saved credentials cannot be read."
fi
