import test from 'node:test';
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import { handleRequest, verifyWebhookSignature } from './worker.mjs';

if (!globalThis.crypto) globalThis.crypto = webcrypto;

const secret = 'synthetic-webhook-secret-for-tests-only';
const appEnv = {
  GITHUB_APP_ID: '12345',
  GITHUB_APP_INSTALLATION_ID: '67890',
  GITHUB_APP_PRIVATE_KEY: '',
  GITHUB_WEBHOOK_SECRET: secret,
  ALLOWED_REPOSITORY: 'tjkilgore93-stack/Ai-automation-agents-e723563b'
};

async function signedRequest(payload, {
  event = 'pull_request',
  delivery = '00000000-0000-4000-8000-000000000001',
  path = '/webhook',
  method = 'POST',
  signingSecret = secret
} = {}) {
  const body = JSON.stringify(payload);
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(signingSecret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const signature = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body)));
  const hex = [...signature].map(x => x.toString(16).padStart(2, '0')).join('');
  return new Request('https://gh-stack.test' + path, {
    method,
    headers: {
      'X-Hub-Signature-256': 'sha256=' + hex,
      'X-GitHub-Event': event,
      'X-GitHub-Delivery': delivery
    },
    body
  });
}

function payload(overrides = {}) {
  return {
    action: 'opened',
    installation: { id: 67890 },
    repository: { full_name: appEnv.ALLOWED_REPOSITORY },
    pull_request: {
      number: 7,
      base: { ref: 'main' },
      head: { sha: 'a'.repeat(40) }
    },
    ...overrides
  };
}

test('webhook signature verification accepts the exact raw body', async () => {
  const body = '{"action":"opened"}';
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const signature = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body)));
  const hex = [...signature].map(x => x.toString(16).padStart(2, '0')).join('');
  assert.equal(await verifyWebhookSignature(body, 'sha256=' + hex, secret), true);
  assert.equal(await verifyWebhookSignature(body + ' ', 'sha256=' + hex, secret), false);
  assert.equal(await verifyWebhookSignature(body, 'sha256=invalid', secret), false);
});

test('rejects invalid signatures before any GitHub API call', async () => {
  const request = await signedRequest(payload());
  const headers = new Headers(request.headers);
  headers.set('X-Hub-Signature-256', 'sha256=' + '0'.repeat(64));
  const invalid = new Request(request.url, { method: 'POST', headers, body: await request.text() });
  let calls = 0;
  const response = await handleRequest(invalid, appEnv, async () => { calls++; throw new Error('unexpected API call'); });
  assert.equal(response.status, 401);
  assert.equal(calls, 0);
});

test('ignores non-PR events and non-open actions after signature verification', async () => {
  let calls = 0;
  const ignoredEvent = await handleRequest(await signedRequest(payload(), { event: 'issues' }), appEnv, async () => { calls++; });
  assert.equal(ignoredEvent.status, 202);
  const ignoredAction = await handleRequest(await signedRequest(payload({ action: 'synchronize' })), appEnv, async () => { calls++; });
  assert.equal(ignoredAction.status, 202);
  assert.equal(calls, 0);
});

test('ignores repositories and base branches outside the explicit allowlist', async () => {
  let calls = 0;
  const otherRepo = await handleRequest(await signedRequest(payload({ repository: { full_name: 'someone/else' } })), appEnv, async () => { calls++; });
  const otherBase = await handleRequest(await signedRequest(payload({ pull_request: { number: 7, base: { ref: 'release' }, head: { sha: 'a'.repeat(40) } } })), appEnv, async () => { calls++; });
  assert.equal(otherRepo.status, 202);
  assert.equal(otherBase.status, 202);
  assert.equal(calls, 0);
});

test('rejects an unexpected installation ID', async () => {
  const response = await handleRequest(await signedRequest(payload({ installation: { id: 999 } })), appEnv, async () => { throw new Error('unexpected API call'); });
  assert.equal(response.status, 403);
});

test('rejects missing configuration, non-POST methods, and wrong paths', async () => {
  const request = await signedRequest(payload());
  assert.equal((await handleRequest(request, { ...appEnv, GITHUB_APP_PRIVATE_KEY: '' }, fetch)).status, 503);
  assert.equal((await handleRequest(new Request('https://gh-stack.test/webhook', { method: 'GET' }), appEnv)).status, 405);
  assert.equal((await handleRequest(await signedRequest(payload(), { path: '/other' }), appEnv)).status, 404);
});

test('rejects oversized payloads and missing delivery identifiers', async () => {
  const huge = new Request('https://gh-stack.test/webhook', {
    method: 'POST',
    headers: { 'X-Hub-Signature-256': 'sha256=' + '0'.repeat(64), 'X-GitHub-Event': 'pull_request', 'X-GitHub-Delivery': 'delivery' },
    body: 'x'.repeat(1_000_001)
  });
  assert.equal((await handleRequest(huge, appEnv)).status, 413);
  const missingDelivery = await signedRequest(payload(), { delivery: '' });
  assert.equal((await handleRequest(missingDelivery, appEnv)).status, 400);
});
