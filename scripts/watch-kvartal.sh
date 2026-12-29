#!/bin/sh
# Adds public checks for the parts of Kvartal. Safe to run again: existing
# checks are kept.
set -eu
cd "$(dirname "$0")/.."
. ./.env
api="http://localhost:${HTTP_PORT:-8090}/api"
jar=$(mktemp)
trap 'rm -f "$jar"' EXIT
json='Content-Type: application/json'

curl -fsS -o /dev/null -c "$jar" -H "$json" --data @- "$api/auth/login" <<EOF
{"email":"$ADMIN_EMAIL","password":"$ADMIN_PASSWORD"}
EOF
existing=$(curl -fsS -b "$jar" "$api/monitors")

add() {
  case "$existing" in *"http://kvartal/api/health/$1\""*) echo "$2: already there"; return ;; esac
  curl -fsS -o /dev/null -b "$jar" -H "$json" --data @- "$api/monitors" <<EOF
{"name":"$2","url":"http://kvartal/api/health/$1","method":"GET","intervalS":5,"timeoutMs":3000,
 "expectedStatus":200,"regions":["fra","nyc","sgp"],"enabled":true,"isPublic":true}
EOF
  echo "$2: added"
}
add orders "Квартал: замовлення"
add payments "Квартал: платежі"
add dispatcher "Квартал: диспетчер"
