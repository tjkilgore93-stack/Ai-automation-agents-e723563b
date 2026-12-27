#!/bin/bash
set -euo pipefail
test "$GITHUB_REF" = refs/heads/test/hf-crm-014-postgres17-20261227
test "$GITHUB_EVENT_NAME" = push
kit="$RUNNER_TEMP/hf-crm-014-kit"
sock=$(mktemp -d "$RUNNER_TEMP/hf21.XXXXXX")
pgname=hf-crm-021-pg
restname=hf-crm-021-rest
cleanup(){
 docker logs "$restname" 2>&1 | tail -60 || :
 docker logs "$pgname" 2>&1 | tail -30 || :
 docker rm -f "$restname" "$pgname" >/dev/null 2>&1 || :
 sudo rm -rf "$sock"
}
trap cleanup EXIT
# Pull a versioned public image and run by resolved digest. No hosted service.
restimage=postgrest/postgrest@sha256:8946b230b8b33207290eed2b876e129e3bffc89a86785a51411f0c6893e62955
docker pull "$restimage"
echo "PostgREST fixture image: $restimage"
restbin=$(docker image inspect "$restimage" --format '{{index .Config.Cmd 0}}')
test -n "$restbin"
echo "PostgREST fixture executable: $restbin"
docker run --rm --network none --entrypoint "$restbin" "$restimage" --version
pguid=$(docker run --rm --network none --entrypoint id hf-crm-014-local -u postgres)
pggid=$(docker run --rm --network none --entrypoint id hf-crm-014-local -g postgres)
mkdir "$sock/pg" "$sock/http"
sudo chown "$pguid:$pggid" "$sock/pg" "$sock/http"
sudo chmod 0700 "$sock/pg"
sudo chmod 0755 "$sock/http"
docker run -d --name "$pgname" --network none --user postgres --entrypoint sh \
 --mount "type=bind,source=$kit,target=/work,readonly" \
 --mount "type=bind,source=$sock/pg,target=/fixture-pg" \
 hf-crm-014-local /work/hf-crm-021/pg-e2e.sh
for i in {1..60}; do
 if docker exec --user postgres "$pgname" test -f /fixture-pg/ready; then break; fi
 sleep 1
done
docker exec --user postgres "$pgname" test -f /fixture-pg/ready
export HF_CRM_021_SECRET=$(openssl rand -hex 32)
# Do not print synthetic key. Both containers have no network or published ports.
docker run -d --name "$restname" --network none --user "$pguid:$pggid" --entrypoint "$restbin" \
 --mount "type=bind,source=$sock/pg,target=/fixture-pg,readonly" \
 --mount "type=bind,source=$sock/http,target=/fixture-http" \
 -e 'PGRST_DB_URI=postgresql://hf21_authenticator@/postgres?host=%2Ffixture-pg&port=55439' \
 -e PGRST_DB_SCHEMAS=public -e PGRST_DB_ANON_ROLE=anon -e PGRST_JWT_AUD=authenticated \
 -e "PGRST_JWT_SECRET=$HF_CRM_021_SECRET" -e PGRST_SERVER_UNIX_SOCKET=/fixture-http/rest.sock \
 -e PGRST_SERVER_UNIX_SOCKET_MODE=666 "$restimage"
test "$(docker inspect -f '{{.HostConfig.NetworkMode}}' "$pgname")" = none
test "$(docker inspect -f '{{.HostConfig.NetworkMode}}' "$restname")" = none
export HF_CRM_021_PG_CONTAINER="$pgname" HF_CRM_021_HTTP_SOCKET="$sock/http/rest.sock"
node --test ci/hf-crm-021/e2e.test.mjs
