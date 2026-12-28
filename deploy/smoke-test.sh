#!/bin/sh
# Installs the current code twice in throwaway stacks: fills the first, backs it up, and
# restores that file into the second. Touches nothing outside its own two stacks.
set -eu
root=$(cd "$(dirname "$0")/.." && pwd)
work=$(mktemp -d)
export INFRAPLOT_IMAGE=infra-plot INFRAPLOT_VERSION=smoke-test

# Usage: stack first|second command...
stack() { (cd "$work/$1/deploy" && export COMPOSE_PROJECT_NAME="infraplot-smoke-$1" && shift && "$@"); }
query() { stack "$1" docker compose exec -T db psql -U infraplot -Atc "$2"; }
fail() { echo "FAILED: $1" >&2; exit 1; }
cleanup() {
    status=$?
    for name in first second; do
        [ -d "$work/$name" ] || continue
        [ "$status" = 0 ] || stack "$name" docker compose logs --tail 30 app db || true
        stack "$name" docker compose down -v --timeout 5 >/dev/null 2>&1 || true
    done
    rm -rf "$work"
}
trap cleanup EXIT

[ -n "${SKIP_BUILD:-}" ] || docker build -t infra-plot:smoke-test "$root"
port=18600
for name in first second; do
    mkdir -p "$work/$name/deploy"
    for item in setup.sh restore.sh docker-compose.yml Caddyfile; do cp "$root/deploy/$item" "$work/$name/deploy/"; done
    stack "$name" ./setup.sh infraplot.localhost
    printf 'HTTP_PORT=127.0.0.1:%s\nHTTPS_PORT=127.0.0.1:%s\n' "$port" "$((port + 1))" >> "$work/$name/deploy/.env"
    port=$((port + 2))
done

echo "== Install and fill the first stack"
stack first docker compose up -d --wait
stack first docker compose exec -T app infraplot demo-data
stack first docker compose exec -T app infraplot create-admin --email admin@example.com --name Admin > /dev/null
for _ in 1 2 3 4 5 6 7 8 9 10; do
    page=$(curl -sk --resolve infraplot.localhost:18601:127.0.0.1 https://infraplot.localhost:18601/) && break
    sleep 1
done
echo "$page" | grep -q '<div id="root">' || fail "the web page is not served over HTTPS"

echo "== Back up"
backup=$(stack first docker compose exec -T app infraplot backup | tail -1 | tr -d '\r')
stack first docker compose cp "app:$backup" "$work/data.ipbak"
grep -aq "admin@example.com" "$work/data.ipbak" && fail "the backup is not encrypted"
servers=$(query first "SELECT count(*) FROM servers")
[ "$servers" -gt 0 ] || fail "no demo servers"

echo "== Restore into an empty stack: with the wrong key, then the right one"
if stack second ./restore.sh "$work/data.ipbak" > "$work/refused" 2>&1; then fail "a wrong key was accepted"; fi
grep -q "wrong backup key" "$work/refused" || { cat "$work/refused"; fail "the wrong key was not the reason"; }
stack second docker compose exec -T app infraplot healthcheck || fail "the server is down after a refused backup"
cp "$work/first/deploy/secrets/"*.key "$work/second/deploy/secrets/"
stack second docker compose down --timeout 5
stack second ./restore.sh "$work/data.ipbak"
[ "$(query second "SELECT count(*) FROM servers")" = "$servers" ] || fail "servers are missing"
[ "$(query second "SELECT count(*) FROM users WHERE email = 'admin@example.com'")" = 1 ] || fail "the account is missing"
stack second docker compose exec -T app infraplot healthcheck
echo "OK: $servers servers restored"
