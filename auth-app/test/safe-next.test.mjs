import test from 'node:test'
import assert from 'node:assert/strict'
import { safeNextPath } from '../lib/supabase/safe-next.mjs'

for (const path of ['/dashboard', '/dashboard/', '/dashboard/leads', '/dashboard/leads/123-abc', '/dashboard?tab=activity#recent']) {
  test(`preserves dashboard destination ${path}`, () => assert.equal(safeNextPath(path), path))
}
for (const input of [null, undefined, [], ['/dashboard', '//evil.invalid'], 42, '', 'https://evil.invalid', '//evil.invalid', '/\\evil.invalid', '/\t/evil.invalid', '/\n/evil.invalid', '/dashboard/../login', '/dashboard/%2e%2e/login', '/dashboard/./leads', '/dashboard/%2f%2fevil.invalid', '/dashboard/%5cevil.invalid', '/dashboard/\u0000', '/api/me', '/dashboard-other', '/signup', '/dashboard/' + 'a'.repeat(2048)]) {
  test(`rejects ${String(JSON.stringify(input)).slice(0, 80)}`, () => assert.equal(safeNextPath(input), '/dashboard'))
}
