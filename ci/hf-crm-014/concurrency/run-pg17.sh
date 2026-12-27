#!/bin/sh
# Run only on a non-root machine with existing PostgreSQL 17, no remote endpoint.
set -eu
root=$(CDPATH= cd -- "$(dirname "$0")/.." && pwd)
cd "$root"
[ "$(id -u)" != 0 ] || { echo 'BLOCKED: run as non-root'; exit 2; }
if [ -d /usr/lib/postgresql/17/bin ]; then PATH=/usr/lib/postgresql/17/bin:$PATH; fi
for x in initdb pg_ctl psql; do
 command -v "$x" >/dev/null || { echo "BLOCKED: missing $x; PostgreSQL 17 required"; exit 2; }
 case "$("$x" --version)" in *' 17.'*) ;; *) echo "BLOCKED: $x must be PostgreSQL 17"; exit 2;; esac
done
command -v python3 >/dev/null || { echo 'BLOCKED: missing Python 3'; exit 2; }
umask 077
base=$(mktemp -d /tmp/hf-crm-013-pg.XXXXXX)
clean(){ env -i PATH="$PATH" LC_ALL=C "$@"; }
cleanup(){ clean pg_ctl -D "$base/data" -m immediate stop >/dev/null 2>&1 || :; rm -rf "$base"; }
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' HUP TERM
printf '%s\n' HF-CRM-013-disposable > "$base/fixture-marker"
clean initdb -D "$base/data" -U hf_test -A trust --no-locale >/dev/null
clean pg_ctl -D "$base/data" -l "$base/postgres.log" -o "-c listen_addresses='' -c unix_socket_permissions=0700 -k $base -p 55439" -w start >/dev/null
sql(){ clean psql -X -v ON_ERROR_STOP=1 -h "$base" -p 55439 -U hf_test -d postgres "$@"; }
for f in ci/hyperfya-crm-postgres17/auth-shim.sql auth-app/supabase/migrations/202612120001_create_personal_organization_foundation.sql ci/hyperfya-crm-postgres17/foundation-fixture.sql recovered-sql/organization_crm.candidate.sql recovered-sql/assertions.sql ci/hyperfya-crm-postgres17/membership-assertions.sql ci/hyperfya-crm-postgres17/mate-persistence.candidate.sql ci/hyperfya-crm-postgres17/mate-persistence-assertions.sql review-patch/outreach-approval.candidate.sql review-patch/outreach-approval-assertions.sql recovered-sql/concurrency-fixture.sql; do sql -f "$f"; done
sql -qAt -f recovered-sql/concurrent-submit.sql > "$base/first" & a=$!
sql -qAt -f recovered-sql/concurrent-submit.sql > "$base/second" & b=$!
ra=0; rb=0; wait "$a" || ra=$?; wait "$b" || rb=$?
[ "$ra" = 0 ] && [ "$rb" = 0 ] || { echo 'FAIL: concurrent submission'; exit 1; }
cmp "$base/first" "$base/second"
grep -Eq '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' "$base/first"
sql -f recovered-sql/concurrency-assertions.sql
# Execute exact recovered upstream consent race script using this isolated socket.
cp ci/hyperfya-crm-postgres17/mate-concurrency-fixture.sql "$base/"
(cd "$base"; . "$root/ci/hyperfya-crm-postgres17/mate-concurrency.sh")
clean python3 "$root/concurrency/approval-races.py" "$base"
echo 'PASS: historical CRM/Mate tests and new outreach race suite.'
