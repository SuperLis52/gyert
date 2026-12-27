#!/usr/bin/env bash
# GitHub-hosted ephemeral runners only. No deployment credentials.
set -euo pipefail
[[ "${GITHUB_ACTIONS:-}" == true ]]
export POSTGRES_PASSWORD="$(openssl rand -hex 32)"
export SESSION_SECRET="$(openssl rand -hex 32)"
export OWNER_SECRET="$(openssl rand -hex 32)"
export APP_ORIGIN=https://localhost:9443
export DATABASE_URL="postgres://postgres:$POSTGRES_PASSWORD@db/gyert_browser"
export CI_DATABASE_URL="postgres://postgres:$POSTGRES_PASSWORD@127.0.0.1:55432/gyert_ci"
docker network create gyert-test
docker run -d --name db --network gyert-test -p 127.0.0.1:55432:5432 \
  -e POSTGRES_PASSWORD -e POSTGRES_DB=gyert_ci \
  postgres:18-bookworm@sha256:d010eedf02d9fddccef1645e12d6ea4154b2b412606e130bc2149740613fcbc0
for i in {1..40}; do
  if docker exec db pg_isready -h 127.0.0.1 -U postgres -d gyert_ci; then break; fi
  sleep 1
done
docker exec db createdb -U postgres gyert_browser
npm test
# The API tests have stopped writing. Stream a custom archive directly between
# PostgreSQL 18 tools in the ephemeral container. No dump enters CI artifacts.
docker exec db createdb -U postgres -T template0 gyert_ci_restore
docker exec db pg_dump -U postgres --format=custom --no-owner --no-acl gyert_ci |
  docker exec -i db pg_restore -U postgres --dbname=gyert_ci_restore \
    --single-transaction --exit-on-error --no-owner --no-acl
node infra/restore.js
docker build --tag gyert:ci .
docker run -d --name gyert-ci --network gyert-test -e APP_ORIGIN -e INVITE_ONLY=false -e GYERT_TEST_MARKET=1 \
  -v "$PWD/infra/mail-fixture.mjs:/tmp/mail-fixture.mjs:ro" -e NODE_OPTIONS=--import=/tmp/mail-fixture.mjs \
  -e GYERT_RESEND_KEY=fixture -e GYERT_MAIL_FROM=test@example.invalid \
  -e SESSION_SECRET -e OWNER_SECRET -e DATABASE_URL gyert:ci
docker run -d --name tls --network gyert-test -p 127.0.0.1:9443:9443 \
  -v "$PWD/infra/Caddyfile:/etc/caddy/Caddyfile:ro" \
  caddy:2.10.2-alpine@sha256:4c6e91c6ed0e2fa03efd5b44747b625fec79bc9cd06ac5235a779726618e530d
curl -kfSs --retry 10 --retry-connrefused --retry-all-errors --retry-delay 2 "$APP_ORIGIN/readyz"
unset DATABASE_URL SESSION_SECRET POSTGRES_PASSWORD CI_DATABASE_URL
npm run browser
