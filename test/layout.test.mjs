import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, existsSync} from 'node:fs';
import api from '../workers/api/src/index.js';
import ai from '../workers/ai/src/index.js';

test('local Workers have no published routes or service bindings', () => {
  for (const name of ['api','ai']) {
    const base = 'workers/' + name + '/';
    const config = JSON.parse(readFileSync(base + 'wrangler.local.jsonc','utf8'));
    assert.deepEqual(Object.keys(config).sort(), ['compatibility_date','main','name','preview_urls','workers_dev']);
    assert.equal(config.name, 'hyperfya-' + name + '-local');
    assert.equal(config.workers_dev, false);
    assert.equal(config.preview_urls, false);
    assert.ok(existsSync(base + config.main));
  }
});
test('API adapter preserves Pages health and rejects non-API paths', async () => {
  const invoke = path => api.fetch(new Request('https://example.invalid'+path), {});
  const health = await (await invoke('/health')).json();
  assert.deepEqual(health, await (await invoke('/api/health')).json());
  assert.equal(health.databaseConfigured, false);
  assert.equal(health.paymentsConfigured, false);
  assert.equal((await invoke('/server.js')).status,404);
});
test('AI placeholder never claims readiness or accepts model requests', async () => {
  const response = await ai.fetch(new Request('https://example.invalid/health'));
  assert.equal(response.status,503);
  assert.equal((await response.json()).ready,false);
  assert.equal((await ai.fetch(new Request('https://example.invalid/chat',{method:'POST'}))).status,404);
});
