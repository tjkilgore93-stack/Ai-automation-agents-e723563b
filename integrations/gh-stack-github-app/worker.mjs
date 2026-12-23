const API = 'https://api.github.com';
const API_VERSION = '2022-11-28';
const MARKER = '<!-- gh-stack-app:pull-request-opened -->';
const encoder = new TextEncoder();

function base64url(bytes) {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}

function pemBytes(pem) {
  const body = pem
    .replace(/-----BEGIN [^-]+-----/g, '')
    .replace(/-----END [^-]+-----/g, '')
    .replace(/\s/g, '');
  const binary = atob(body);
  return Uint8Array.from(binary, char => char.charCodeAt(0));
}

function derLength(length) {
  if (length < 128) return Uint8Array.of(length);
  const bytes = [];
  while (length > 0) {
    bytes.unshift(length & 255);
    length >>>= 8;
  }
  return Uint8Array.of(0x80 | bytes.length, ...bytes);
}

function der(tag, value) {
  const length = derLength(value.length);
  const output = new Uint8Array(1 + length.length + value.length);
  output[0] = tag;
  output.set(length, 1);
  output.set(value, 1 + length.length);
  return output;
}

function concat(...arrays) {
  const output = new Uint8Array(arrays.reduce((total, item) => total + item.length, 0));
  let offset = 0;
  for (const item of arrays) {
    output.set(item, offset);
    offset += item.length;
  }
  return output;
}

function pkcs8Key(pem) {
  const raw = pemBytes(pem);
  if (pem.includes('BEGIN PRIVATE KEY')) return raw;
  if (!pem.includes('BEGIN RSA PRIVATE KEY')) {
    throw new Error('GitHub App key must be PKCS#8 or RSA PKCS#1 PEM');
  }
  // PKCS#8 wrapper for the RSA PKCS#1 key downloaded from GitHub.
  const algorithm = Uint8Array.of(
    0x30, 0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01, 0x05, 0x00
  );
  return der(0x30, concat(Uint8Array.of(0x02, 0x01, 0x00), algorithm, der(0x04, raw)));
}

async function appJwt(env) {
  const now = Math.floor(Date.now() / 1000);
  const header = base64url(encoder.encode(JSON.stringify({ alg: 'RS256', typ: 'JWT' })));
  const claims = base64url(encoder.encode(JSON.stringify({
    iat: now - 30,
    exp: now + 8 * 60,
    iss: String(env.GITHUB_APP_ID)
  })));
  const unsigned = header + '.' + claims;
  const key = await crypto.subtle.importKey(
    'pkcs8',
    pkcs8Key(env.GITHUB_APP_PRIVATE_KEY),
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const signature = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, encoder.encode(unsigned));
  return unsigned + '.' + base64url(new Uint8Array(signature));
}

function constantTimeEqual(left, right) {
  if (left.length !== right.length) return false;
  let difference = 0;
  for (let i = 0; i < left.length; i++) {
    difference |= left.charCodeAt(i) ^ right.charCodeAt(i);
  }
  return difference === 0;
}

export async function verifyWebhookSignature(rawBody, signature, secret) {
  if (!signature || !/^sha256=[a-f0-9]{64}$/i.test(signature) || !secret) return false;
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const digest = new Uint8Array(await crypto.subtle.sign('HMAC', key, (typeof rawBody === 'string' ? encoder.encode(rawBody) : rawBody)));
  const expected = 'sha256=' + [...digest].map(byte => byte.toString(16).padStart(2, '0')).join('');
  return constantTimeEqual(expected, signature.toLowerCase());
}

async function githubRequest(fetchImpl, path, token, init = {}) {
  return fetchImpl(API + path, {
    ...init,
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: 'Bearer ' + token,
      'X-GitHub-Api-Version': API_VERSION,
      'Content-Type': 'application/json',
      'User-Agent': 'gh-stack-github-app',
      ...(init.headers || {})
    },
    redirect: 'error'
  });
}

async function installationToken(fetchImpl, env, installationId) {
  const jwt = await appJwt(env);
  const response = await fetchImpl(
    API + '/app/installations/' + encodeURIComponent(installationId) + '/access_tokens',
    {
      method: 'POST',
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: 'Bearer ' + jwt,
        'X-GitHub-Api-Version': API_VERSION,
        'Content-Type': 'application/json',
        'User-Agent': 'gh-stack-github-app'
      },
      body: '{}',
      redirect: 'error'
    }
  );
  if (!response.ok) throw new Error('GitHub installation token request failed: ' + response.status);
  const data = await response.json();
  if (typeof data.token !== 'string' || !data.token) throw new Error('GitHub returned no installation token');
  return data.token;
}

async function readBodyLimited(request, limit) {
  if (!request.body) return new Uint8Array(0);
  const reader = request.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > limit) {
        await reader.cancel();
        throw new RangeError('Payload too large');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const body = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { body.set(chunk, offset); offset += chunk.byteLength; }
  return body;
}

export async function handleRequest(request, env, fetchImpl = fetch) {
  if (request.method !== 'POST') return new Response('Method not allowed', { status: 405 });
  const url = new URL(request.url);
  if (url.pathname !== '/webhook') return new Response('Not found', { status: 404 });

  const required = ['GITHUB_APP_ID', 'GITHUB_APP_INSTALLATION_ID', 'GITHUB_APP_PRIVATE_KEY', 'GITHUB_WEBHOOK_SECRET', 'ALLOWED_REPOSITORY'];
  if (!env.GH_STACK_DEDUPE || typeof env.GH_STACK_DEDUPE.idFromName !== 'function' || typeof env.GH_STACK_DEDUPE.get !== 'function') return new Response('Deduplication service is not configured', { status: 503 });
  if (required.some(name => typeof env[name] !== 'string' || !env[name])) {
    return new Response('GitHub App is not configured', { status: 503 });
  }

  const declaredLength = Number(request.headers.get('Content-Length') || 0);
  if (declaredLength > 1_000_000) return new Response('Payload too large', { status: 413 });
  let rawBody;
  try { rawBody = await readBodyLimited(request, 1_000_000); }
  catch (error) { return new Response(error instanceof RangeError ? 'Payload too large' : 'Invalid request body', { status: error instanceof RangeError ? 413 : 400 }); }
  const valid = await verifyWebhookSignature(
    rawBody,
    request.headers.get('X-Hub-Signature-256'),
    env.GITHUB_WEBHOOK_SECRET
  );
  if (!valid) return new Response('Invalid webhook signature', { status: 401 });

  const event = request.headers.get('X-GitHub-Event');
  const delivery = request.headers.get('X-GitHub-Delivery');
  if (!delivery) return new Response('Missing delivery identifier', { status: 400 });
  if (event !== 'pull_request') return Response.json({ accepted: true, action: 'ignored-event' }, { status: 202 });

  let payload;
  try {
    payload = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(rawBody));
  } catch {
    return new Response('Invalid JSON', { status: 400 });
  }

  if (payload.action !== 'opened') return Response.json({ accepted: true, action: 'ignored-action' }, { status: 202 });
  const repo = payload.repository?.full_name;
  const number = payload.pull_request?.number;
  const baseBranch = payload.pull_request?.base?.ref;
  const headSha = payload.pull_request?.head?.sha;
  const installationId = String(payload.installation?.id || '');
  if (repo !== env.ALLOWED_REPOSITORY || baseBranch !== 'main') {
    return Response.json({ accepted: true, action: 'ignored-target' }, { status: 202 });
  }
  if (!Number.isSafeInteger(number) || number < 1 || !/^[a-f0-9]{40}$/i.test(headSha || '')) {
    return new Response('Invalid pull request payload', { status: 400 });
  }
  if (installationId !== env.GITHUB_APP_INSTALLATION_ID) {
    return new Response('Unexpected installation', { status: 403 });
  }

  const owner = crypto.randomUUID();
  const key = 'a';
  const stub = env.GH_STACK_DEDUPE.get(env.GH_STACK_DEDUPE.idFromName(repo + '#' + number));
  const call = (path, extra = {}) => stub.fetch('https://dedupe.internal/' + path, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ key, owner, ...extra })
  });
  const response = await call('reserve');
  if (response.status === 409) return new Response('Reservation busy', { status: 503 });
  if (!response.ok) throw new Error('Reservation failed');
  const reservation = await response.json();
  if (reservation.state === 'complete') return Response.json({ accepted: true, action: 'already-processed' });
  if (reservation.state !== 'reserved') throw new Error('Invalid reservation');
  const complete = async () => {
    if (!(await call('complete')).ok) throw new Error('Completion failed');
  };
  try {
    const token = await installationToken(fetchImpl, env, installationId);
    const reviewPath = '/repos/' + encodeURIComponent(repo.split('/')[0]) +
      '/' + encodeURIComponent(repo.split('/')[1]) + '/pulls/' + number + '/reviews';
    let found = false;
    for (let page = 1; page <= 100; page++) {
      const list = await githubRequest(fetchImpl, reviewPath + '?per_page=100&page=' + page, token);
      if (!list.ok) throw new Error('Review inspection failed');
      const reviews = await list.json();
      if (!Array.isArray(reviews)) throw new Error('Invalid review response');
      if (reviews.some(review => String(review.performed_via_github_app?.id) === env.GITHUB_APP_ID &&
          typeof review.body === 'string' && review.body.startsWith(MARKER))) {
        found = true;
        break;
      }
      if (reviews.length < 100) break;
      if (page === 100) throw new Error('Review pagination limit reached');
    }
    if (found) {
      await complete();
      return Response.json({ accepted: true, action: 'already-commented' });
    }

    const body = MARKER + '\n' +
      'gh-stack received this pull request. Automated checks will report their results through GitHub Actions. ' +
      'This app does not modify code, approve or merge pull requests, deploy services, or change production resources.\n\n' +
      'Head commit: `' + headSha + '`';
    if (reservation.uncertain) throw new Error('Uncertain previous write requires manual reconciliation');
    const created = await githubRequest(fetchImpl, reviewPath, token, {
      method: 'POST',
      body: JSON.stringify({ commit_id: headSha, event: 'COMMENT', body })
    });
    if (!created.ok) throw new Error('Could not create pull-request comment: ' + created.status);
    await complete();
    return Response.json({ accepted: true, action: 'commented', pull_request: number }, { status: 201 });
  } catch (error) {
    await call('release', { definitiveNoWrite: false });
    throw error;
  }
}

export default {
  async fetch(request, env) {
    try {
      return await handleRequest(request, env);
    } catch {
      // Never log payloads, credentials, JWTs, or provider response bodies.
      return new Response('GitHub App request failed', { status: 502 });
    }
  }
};

export { WebhookDedup } from './dedupe.mjs';
