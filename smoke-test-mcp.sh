#!/usr/bin/env bash
set -euo pipefail

# Required environment variables:
#   MCP_URL        (default: http://localhost:3000/mcp)
#   TOKEN_TENANT_A (e.g. hyf_tenant_a_token)
#   TOKEN_TENANT_B (e.g. hyf_tenant_b_token)

MCP_URL="${MCP_URL:-http://localhost:3000/mcp}"
TOKEN_A="${TOKEN_TENANT_A:?Set TOKEN_TENANT_A to Tenant A's bearer token}"
TOKEN_B="${TOKEN_TENANT_B:?Set TOKEN_TENANT_B to Tenant B's bearer token}"

TMP_BODY="$(mktemp)"
trap 'rm -f "$TMP_BODY"' EXIT

pass() { printf "  [PASS] %s\n" "$1"; }
fail() { printf "  [FAIL] %s\n" "$1" >&2; exit 1; }

mcp_call() {
  local auth_header="$1"
  local payload="$2"

  if [[ -n "$auth_header" ]]; then
    curl -sS -o "$TMP_BODY" -w "%{http_code}" "$MCP_URL" \
      -H "Authorization: $auth_header" \
      -H "Content-Type: application/json" \
      -H "Accept: application/json, text/event-stream" \
      -d "$payload"
  else
    curl -sS -o "$TMP_BODY" -w "%{http_code}" "$MCP_URL" \
      -H "Content-Type: application/json" \
      -H "Accept: application/json, text/event-stream" \
      -d "$payload"
  fi
}

echo "Running Hyperfya /mcp smoke tests against: $MCP_URL"
echo "--------------------------------------------------------"

# 1. Missing Authorization header -> 401
STATUS=$(mcp_call "" '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}')
[[ "$STATUS" == "401" ]] && pass "Missing token rejected with HTTP 401" \
  || fail "Expected 401 for missing token, got $STATUS"

# 2. Invalid bearer token -> 401
STATUS=$(mcp_call "Bearer hyf_bogus_invalid_token_000000" '{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}')
[[ "$STATUS" == "401" ]] && pass "Bogus token rejected with HTTP 401" \
  || fail "Expected 401 for bogus token, got $STATUS"

# 3. Valid token -> 200 & discover notes_* tool names
STATUS=$(mcp_call "Bearer $TOKEN_A" '{"jsonrpc":"2.0","id":3,"method":"tools/list","params":{}}')
[[ "$STATUS" == "200" ]] && pass "Authenticated tools/list succeeded (HTTP 200)" \
  || fail "Expected 200 for Tenant A tools/list, got $STATUS"

TOOLS_PAYLOAD="$(cat "$TMP_BODY")"
CREATE_TOOL="${CREATE_TOOL:-notes_create}"
LIST_TOOL="${LIST_TOOL:-$(grep -oE 'notes_(list|all)' <<<"$TOOLS_PAYLOAD" | head -n1 || echo "notes_list")}"
GET_TOOL="${GET_TOOL:-$(grep -oE 'notes_(get|read)' <<<"$TOOLS_PAYLOAD" | head -n1 || echo "notes_get")}"
DELETE_TOOL="${DELETE_TOOL:-$(grep -oE 'notes_(delete|remove)' <<<"$TOOLS_PAYLOAD" | head -n1 || echo "notes_delete")}"

# 4. Tenant A creates a canary note
CANARY="hyf-canary-$(date +%s)-$$"
CREATE_JSON=$(printf '{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"%s","arguments":{"title":"%s"}}}' "$CREATE_TOOL" "$CANARY")

STATUS=$(mcp_call "Bearer $TOKEN_A" "$CREATE_JSON")
CREATE_RESP="$(cat "$TMP_BODY")"
[[ "$STATUS" == "200" ]] || fail "Tenant A $CREATE_TOOL failed with HTTP $STATUS: $CREATE_RESP"

NOTE_ID="$(grep -oE '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}' <<<"$CREATE_RESP" | head -n1 || true)"
[[ -n "$NOTE_ID" ]] && pass "Tenant A created canary record ($NOTE_ID)" \
  || fail "Could not extract UUID from $CREATE_TOOL response: $CREATE_RESP"

# 5. Tenant B lists records -> must NOT contain Tenant A's canary or UUID
LIST_JSON=$(printf '{"jsonrpc":"2.0","id":5,"method":"tools/call","params":{"name":"%s","arguments":{}}}' "$LIST_TOOL")
STATUS=$(mcp_call "Bearer $TOKEN_B" "$LIST_JSON")
LIST_RESP="$(cat "$TMP_BODY")"
[[ "$STATUS" == "200" ]] || fail "Tenant B $LIST_TOOL failed with HTTP $STATUS"

if grep -qF "$CANARY" <<<"$LIST_RESP" || grep -qF "$NOTE_ID" <<<"$LIST_RESP"; then
  fail "RLS LEAK: Tenant B saw Tenant A record in $LIST_TOOL!"
fi
pass "Tenant B $LIST_TOOL sees zero rows from Tenant A"

# 6. Tenant B attempts direct read by Tenant A's UUID -> must NOT leak canary title
GET_JSON=$(printf '{"jsonrpc":"2.0","id":6,"method":"tools/call","params":{"name":"%s","arguments":{"id":"%s"}}}' "$GET_TOOL" "$NOTE_ID")
mcp_call "Bearer $TOKEN_B" "$GET_JSON" >/dev/null
GET_RESP="$(cat "$TMP_BODY")"

if grep -qF "$CANARY" <<<"$GET_RESP"; then
  fail "RLS LEAK: Tenant B read Tenant A record by UUID via $GET_TOOL!"
fi
pass "Tenant B blocked from reading Tenant A record by UUID"

# 7. Tenant B attempts direct delete by Tenant A's UUID
DEL_B_JSON=$(printf '{"jsonrpc":"2.0","id":7,"method":"tools/call","params":{"name":"%s","arguments":{"id":"%s"}}}' "$DELETE_TOOL" "$NOTE_ID")
mcp_call "Bearer $TOKEN_B" "$DEL_B_JSON" >/dev/null

# 8. Verify Tenant A's record STILL exists after Tenant B's delete attempt
VERIFY_A_JSON=$(printf '{"jsonrpc":"2.0","id":8,"method":"tools/call","params":{"name":"%s","arguments":{}}}' "$LIST_TOOL")
STATUS=$(mcp_call "Bearer $TOKEN_A" "$VERIFY_A_JSON")
VERIFY_A_RESP="$(cat "$TMP_BODY")"

if ! grep -qF "$NOTE_ID" <<<"$VERIFY_A_RESP" && ! grep -qF "$CANARY" <<<"$VERIFY_A_RESP"; then
  fail "RLS LEAK: Tenant B deleted Tenant A record ($NOTE_ID)!"
fi
pass "Tenant B blocked from deleting Tenant A record by UUID"

# 9. Tenant-arg spoofing check: pass tenant_id in tool arguments as Tenant B
SPOOF_JSON=$(printf '{"jsonrpc":"2.0","id":9,"method":"tools/call","params":{"name":"%s","arguments":{"tenant_id":"00000000-0000-0000-0000-000000000000"}}}' "$LIST_TOOL")
mcp_call "Bearer $TOKEN_B" "$SPOOF_JSON" >/dev/null
SPOOF_RESP="$(cat "$TMP_BODY")"

if grep -qF "$CANARY" <<<"$SPOOF_RESP"; then
  fail "TENANT BINDING LEAK: Model-supplied tenant_id leaked Tenant A data!"
fi
pass "Server-bound tenant context ignored/rejected model-supplied tenant_id"

# 10. Cleanup Tenant A canary record
CLEANUP_JSON=$(printf '{"jsonrpc":"2.0","id":10,"method":"tools/call","params":{"name":"%s","arguments":{"id":"%s"}}}' "$DELETE_TOOL" "$NOTE_ID")
mcp_call "Bearer $TOKEN_A" "$CLEANUP_JSON" >/dev/null
pass "Cleaned up Tenant A canary record"

echo "--------------------------------------------------------"
echo "ALL SMOKE CHECKS PASSED."

# Run against local or live staging:
# MCP_URL="https://your-staging-domain.com/mcp" \
# TOKEN_TENANT_A="tenant_a_token" \
# TOKEN_TENANT_B="tenant_b_token" \
# ./smoke-test-mcp.sh
