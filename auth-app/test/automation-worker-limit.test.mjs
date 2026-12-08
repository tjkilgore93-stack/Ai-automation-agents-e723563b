import test from 'node:test'
import assert from 'node:assert/strict'
import { MAX_AUTOMATION_JOB_BATCH, parseAutomationJobLimit } from '../lib/automation/worker-limit.mjs'

test('worker uses the safe maximum batch only when the body or limit is omitted', () => {
  assert.equal(MAX_AUTOMATION_JOB_BATCH, 2)
  assert.equal(parseAutomationJobLimit(undefined), 2)
  assert.equal(parseAutomationJobLimit({}), 2)
  assert.equal(parseAutomationJobLimit({ other: true }), 2)
})

test('worker accepts only integer batches within the configured bound', () => {
  assert.equal(parseAutomationJobLimit({ limit: 1 }), 1)
  assert.equal(parseAutomationJobLimit({ limit: 2 }), 2)
  assert.equal(parseAutomationJobLimit({ limit: '1' }), 1)
  assert.equal(parseAutomationJobLimit({ limit: '2' }), 2)
  for (const body of [
    null,
    { limit: 0 },
    { limit: 3 },
    { limit: 1.5 },
    { limit: 'invalid' },
    { limit: null },
    { limit: true },
    { limit: false },
    { limit: '' },
    { limit: ' 2 ' },
    { limit: '2\n' },
    { limit: '1\r' },
    [],
    '2',
    2,
  ]) {
    assert.equal(parseAutomationJobLimit(body), null)
  }
})
