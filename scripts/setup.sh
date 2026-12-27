#!/bin/sh
# Creates .env with random secrets. Never overwrites an existing file.
set -eu
cd "$(dirname "$0")/.."
if [ -f .env ]; then echo ".env already exists"; exit 0; fi
umask 077
cat > .env <<EOF
HTTP_PORT=8090
POSTGRES_PASSWORD=$(openssl rand -hex 16)
JWT_SECRET=$(openssl rand -hex 32)
ADMIN_EMAIL=admin@pulse.local
ADMIN_PASSWORD=$(openssl rand -hex 8)
COOKIE_SECURE=false
EOF
echo ".env created. The admin password is in ADMIN_PASSWORD."
