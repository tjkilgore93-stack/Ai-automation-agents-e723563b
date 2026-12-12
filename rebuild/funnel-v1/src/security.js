import { createHmac, timingSafeEqual } from 'node:crypto';

export function verifyStripeSignature(rawBody, header, secret, nowSeconds = Math.floor(Date.now() / 1000), toleranceSeconds = 300) {
  if (!Buffer.isBuffer(rawBody) || typeof header !== 'string' || !secret) return false;
  const parts = header.split(',').map((part) => part.trim().split('='));
  const timestamp = Number(parts.find(([key]) => key === 't')?.[1]);
  const signatures = parts.filter(([key]) => key === 'v1').map(([, value]) => value);
  if (!Number.isInteger(timestamp) || Math.abs(nowSeconds - timestamp) > toleranceSeconds || signatures.length === 0) return false;
  const expected = createHmac('sha256', secret).update(String(timestamp)).update('.').update(rawBody).digest();
  return signatures.some((candidate) => {
    if (!/^[a-f0-9]{64}$/i.test(candidate)) return false;
    const actual = Buffer.from(candidate, 'hex');
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  });
}

export function createAccessToken({ orderId, email, expiresAt }, secret) {
  if (!secret || Buffer.byteLength(secret) < 32) throw new Error('ACCESS_TOKEN_SECRET must contain at least 32 bytes.');
  if (!orderId || !email || !Number.isInteger(expiresAt)) throw new TypeError('A purchase order, email, and integer expiry are required.');
  const payload = Buffer.from(JSON.stringify({ orderId, email: email.trim().toLowerCase(), expiresAt })).toString('base64url');
  const signature = createHmac('sha256', secret).update(payload).digest('base64url');
  return payload + '.' + signature;
}

export function verifyAccessToken(token, { secret, nowSeconds = Math.floor(Date.now() / 1000) }) {
  if (typeof token !== 'string' || !secret || Buffer.byteLength(secret) < 32) return null;
  const [payload, signature, extra] = token.split('.');
  if (!payload || !signature || extra !== undefined) return null;
  const expected = createHmac('sha256', secret).update(payload).digest();
  let actual;
  try { actual = Buffer.from(signature, 'base64url'); } catch { return null; }
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;
  try {
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (!claims.orderId || !claims.email || !Number.isInteger(claims.expiresAt) || claims.expiresAt <= nowSeconds) return null;
    return claims;
  } catch { return null; }
}
