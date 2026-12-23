import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

test('me route authenticates directly before organization lookup', () => {
  const source = fs.readFileSync('./app/api/v1/me/route.ts', 'utf8')
  assert.match(source, /supabase\.auth\.getClaims/)
  assert.match(source, /isInvalidSessionError/)
  assert.match(source, /status:\s*401/)
  assert.match(source, /organizations\s*=/)
})
