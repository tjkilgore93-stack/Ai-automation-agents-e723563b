#!/bin/sh
# Materialize the existing verified kit into an empty disposable directory.
# Does not run PostgreSQL or invoke a network service.
set -eu
[ "$#" = 1 ] || { echo 'Usage: sh prepare-r4.sh <new-empty-directory>' >&2; exit 2; }
root=$(CDPATH= cd -- "$(dirname "$0")/../.." && pwd)
src="$root/ci/hyperfya-crm-postgres17"
kit=$1
[ -d "$kit" ] && [ -z "$(ls -A "$kit")" ] || { echo 'R4 destination must be an existing empty directory' >&2; exit 2; }
archive="$src/v3.2-test-kit.tar.gz"
echo "9c1ae01c849621e16c536b854196a78cd64b7da1aa70636ef421134885dcdad4  $archive" | sha256sum -c -
foundation="$root/auth-app/supabase/migrations/202612120001_create_personal_organization_foundation.sql"
test "$(git hash-object "$foundation")" = 7e2d8cc16d63526decd3d97fe299e1f0504c8042
tar -xzf "$archive" --no-same-owner -C "$kit"
cat "$src/auth-shim.sql" "$foundation" "$src/foundation-fixture.sql" > "$kit/fixture.sql"
cat "$src/membership-assertions.sql" >> "$kit/assertions.sql"
cp "$src/mate-persistence.candidate.sql" "$src/mate-persistence-assertions.sql" "$src/mate-concurrency-fixture.sql" "$kit/"
cp "$src"/r4-*.sql "$kit/"
printf '\n\\ir mate-persistence.candidate.sql\n\\ir mate-persistence-assertions.sql\n\\ir r4-mate-authorization-assertions.sql\n' >> "$kit/assertions.sql"
printf '\n' >> "$kit/run-local.sh"
cat "$src/mate-concurrency.sh" "$src/r4-assessment-concurrency.sh" >> "$kit/run-local.sh"
chmod -R a+rX "$kit"
sh -n "$kit/run-local.sh"
(cd "$kit" && sha256sum -- *)
