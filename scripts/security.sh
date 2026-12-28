#!/bin/sh
# Attacks the running system and checks that every attack fails.
set -u
cd "$(dirname "$0")/.."
url=${1:-http://localhost:8090}
bad=0
check() { # what, expected, got
  if [ "$2" = "$3" ]; then echo "ok    $1"; else echo "FAIL  $1: expected '$2', got '$3'"; bad=1; fi
}
code() { curl -s -o /dev/null -m 10 -w '%{http_code}' "$@"; }
header() { curl -sI "$1" | tr -d '\r' | grep -ic "^$2:"; }
inside() { service=$1; shift; docker compose exec -T "$service" "$@" >/dev/null 2>&1 && echo yes || echo no; }

asset=$(curl -s "$url/" | grep -oE '[^"]+\.js' | grep -v theme | head -1)
for path in / "/${asset#/}"; do
  for name in Content-Security-Policy X-Content-Type-Options Permissions-Policy; do check "$name on $path" 1 "$(header "$url$path" $name)"; done
done
check "a body of 1 MB" 413 "$(head -c 1000000 /dev/zero | code -X POST --data-binary @- "$url/api/auth/demo")"
for s in core analytics web; do
  check "$s does not run as root" no "$(inside $s sh -c '[ "$(id -u)" = 0 ]')"
  check "$s cannot change its files" no "$(inside $s sh -c 'touch /usr/local/bin/x || touch /etc/x')"
done
check "a request from another site" 403 "$(code -X POST -H 'Origin: https://evil.example' -H 'Sec-Fetch-Site: cross-site' "$url/api/auth/demo")"
check "analytics cannot reach the internet" no "$(inside analytics python -c "import urllib.request as r; r.urlopen('https://example.com', timeout=3)")"
for path in monitors users audit incidents webhooks; do check "$path without a session" 401 "$(code "$url/api/$path")"; done
many=$(for _ in $(seq 40); do code -X POST -H 'Content-Type: application/json' -d '{"email":"admin@pulse.local","password":"guess"}' "$url/api/auth/login"; echo; done | grep -c 429)
check "guessing the password is stopped" yes "$([ "$many" -gt 10 ] && echo yes || echo no)"
check "the site cannot reach the database" no "$(inside web nc -z -w 2 postgres 5432)"
exit $bad
