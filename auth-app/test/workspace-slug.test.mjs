import test from 'node:test'
import assert from 'node:assert/strict'
import { slugifyWorkspaceName } from '../lib/workspace/slug.mjs'

test('creates a lowercase hyphenated slug', () => {
  assert.equal(slugifyWorkspaceName('Hyperfya Business Workspace'), 'hyperfya-business-workspace')
})

test('normalizes accents and punctuation', () => {
  assert.equal(slugifyWorkspaceName('Café & Co. — Tennessee!'), 'cafe-co-tennessee')
})

test('bounds slug length and removes trailing separators', () => {
  assert.equal(slugifyWorkspaceName('A'.repeat(80)).length, 60)
  assert.equal(slugifyWorkspaceName('  --Alpha---Beta--  '), 'alpha-beta')
})

test('rejects no input by returning an empty slug', () => {
  assert.equal(slugifyWorkspaceName(''), '')
  assert.equal(slugifyWorkspaceName(null), '')
})
