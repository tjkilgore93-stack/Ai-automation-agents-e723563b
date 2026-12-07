import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const scriptPath = new URL('../supabase/operations/bootstrap-founder.sql', import.meta.url)
const sql = (await readFile(scriptPath, 'utf8')).toLowerCase().replace(/\s+/g, ' ')

test('bootstrap requires an explicit verified founder email placeholder', () => {
  assert.match(sql, /replace_with_verified_founder_email/)
  assert.match(sql, /from auth\.users/)
  assert.match(sql, /into strict v_founder_user_id/)
})

test('bootstrap refuses to create a second active founder', () => {
  assert.match(sql, /role = 'founder'/)
  assert.match(sql, /status = 'active'/)
  assert.match(sql, /active_founder_already_exists/)
})

test('bootstrap only inserts founder role and never promotes through client input', () => {
  assert.match(sql, /insert into public\.workspace_roles \(user_id, role, status\)/)
  assert.match(sql, /values \(v_founder_user_id, 'founder', 'active'\)/)
  assert.doesNotMatch(sql, /update public\.workspace_roles/)
})
