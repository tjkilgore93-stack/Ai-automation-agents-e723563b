#!/bin/sh
# Only under network-none disposable runner, exact fixture scripts; no live endpoint.
set -eu
cd /work
[ "$(id -u)" != 0 ] && [ -d /fixture-pg ] && [ ! -e /fixture-pg/ready ] || exit 2
PATH=/usr/lib/postgresql/17/bin:$PATH
case "$(postgres --version)" in *' 17.'*) ;; *) exit 2;; esac
umask 077
base=$(mktemp -d /tmp/hf-crm-021-pg.XXXXXX)
clean(){ env -i PATH="$PATH" LC_ALL=C "$@"; }
cleanup(){ clean pg_ctl -D "$base/data" -m immediate stop >/dev/null 2>&1 || :; rm -rf "$base"; rm -f /fixture-pg/ready; }
trap cleanup EXIT
trap 'exit 143' HUP TERM INT
clean initdb -D "$base/data" -U hf_test -A trust --no-locale >/dev/null
clean pg_ctl -D "$base/data" -l "$base/postgres.log" -o "-c listen_addresses='' -c unix_socket_permissions=0700 -k /fixture-pg -p 55439" -w start >/dev/null
sql(){ clean psql -X -v ON_ERROR_STOP=1 -h /fixture-pg -p 55439 -U hf_test -d postgres "$@"; }
for f in ci/hyperfya-crm-postgres17/auth-shim.sql auth-app/supabase/migrations/202612120001_create_personal_organization_foundation.sql ci/hyperfya-crm-postgres17/foundation-fixture.sql recovered-sql/organization_crm.candidate.sql ci/hyperfya-crm-postgres17/mate-persistence.candidate.sql review-patch/outreach-approval.candidate.sql auth-app/supabase/migrations/202612010001_create_workspace_roles.sql hf-crm-016/founder-review.candidate.sql hf-crm-020/pg/prospect-register.candidate.sql hf-crm-021/seed.sql; do sql -f "$f"; done
sql -c "SELECT current_setting('server_version_num') AS version,inet_server_addr() IS NULL AS socket_only"
touch /fixture-pg/ready
echo 'PASS: isolated PG17 seed and PostgREST login fixture ready'
while :; do sleep 1; done
