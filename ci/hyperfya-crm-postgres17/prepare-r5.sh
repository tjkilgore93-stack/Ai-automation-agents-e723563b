#!/bin/sh
# Existing R4 kit remains unchanged; append only the review-only R5 tests.
set -eu
[ "$#" = 1 ] || exit 2
src=$(CDPATH= cd -- "$(dirname "$0")" && pwd)
sh "$src/prepare-r4.sh" "$1"
cp "$src/r5-approval.candidate.sql" "$src/r5-approval-assertions.sql" "$1/"
printf '\n' >> "$1/run-local.sh"
cat "$src/r5-approval-concurrency.sh" >> "$1/run-local.sh"
chmod -R a+rX "$1"
sh -n "$1/run-local.sh"
(cd "$1" && sha256sum -- *)
