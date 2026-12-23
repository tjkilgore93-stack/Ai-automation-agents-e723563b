/**
 * gh-stack Durable Object: atomic per-delivery/per-PR reservation.
 * Reservations are deliberately retained after uncertain failures so a retry
 * must reconcile GitHub's review marker before attempting another write.
 */
export class WebhookDedup {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
  }

  async fetch(request) {
    if (request.method !== 'POST') return new Response('Method not allowed', { status: 405 });
    const url = new URL(request.url);
    let input;
    try { input = await request.json(); } catch { return new Response('Invalid JSON', { status: 400 }); }
    if (url.pathname === '/reserve') return this.reserve(input);
    if (url.pathname === '/complete') return this.complete(input);
    if (url.pathname === '/release') return this.release(input);
    return new Response('Not found', { status: 404 });
  }

  async reserve({ key, owner, now = Date.now(), leaseMs = 120000 }) {
    if (typeof key !== 'string' || !/^[a-f0-9-]{1,128}$/i.test(key) ||
        typeof owner !== 'string' || owner.length < 8 || owner.length > 128) {
      return Response.json({ error: 'Invalid reservation' }, { status: 400 });
    }
    const result = await this.ctx.storage.transaction(async txn => {
      const current = await txn.get(key);
      if (current?.state === 'complete') return { state: 'complete' };
      if (current?.state === 'processing' && current.leaseUntil > now) return { state: 'busy' };
      // An expired or uncertain reservation is returned for reconciliation,
      // not silently discarded. Only the same stable key can be reclaimed.
      await txn.put(key, { state: 'processing', owner, leaseUntil: now + leaseMs,
        attempts: (current?.attempts || 0) + 1, uncertain: current?.state === 'processing' });
      return { state: 'reserved', uncertain: current?.state === 'processing' };
    });
    return Response.json(result, { status: result.state === 'busy' ? 409 : 200 });
  }

  async complete({ key, owner }) {
    if (!key || !owner) return new Response('Invalid reservation', { status: 400 });
    const ok = await this.ctx.storage.transaction(async txn => {
      const current = await txn.get(key);
      if (!current || current.owner !== owner || current.state !== 'processing') return false;
      await txn.put(key, { ...current, state: 'complete', completedAt: Date.now(), leaseUntil: 0 });
      return true;
    });
    return Response.json({ completed: ok }, { status: ok ? 200 : 409 });
  }

  async release({ key, owner, definitiveNoWrite = false }) {
    if (!key || !owner) return new Response('Invalid reservation', { status: 400 });
    const ok = await this.ctx.storage.transaction(async txn => {
      const current = await txn.get(key);
      if (!current || current.owner !== owner || current.state !== 'processing') return false;
      // Release only when the caller can prove GitHub did not accept a write.
      if (definitiveNoWrite) await txn.delete(key);
      else await txn.put(key, { ...current, uncertain: true, leaseUntil: 0 });
      return true;
    });
    return Response.json({ released: ok, retainedForReconciliation: ok && !definitiveNoWrite }, { status: ok ? 200 : 409 });
  }
}
