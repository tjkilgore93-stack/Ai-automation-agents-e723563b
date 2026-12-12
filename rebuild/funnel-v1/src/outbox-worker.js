import pg from 'pg';
import { createAccessToken } from './security.js';

const { Pool } = pg;
const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 3 });

async function claimOne() {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await client.query(
      `WITH candidate AS (
         SELECT id FROM email_outbox
         WHERE ((status IN ('pending','failed') AND available_at <= now())
           OR (status='sending' AND locked_until < now()))
         ORDER BY created_at
         FOR UPDATE SKIP LOCKED LIMIT 1
       )
       UPDATE email_outbox e SET status='sending',attempts=attempts+1,
         locked_until=now()+interval '2 minutes',updated_at=now()
       FROM candidate WHERE e.id=candidate.id RETURNING e.*`
    );
    await client.query('COMMIT');
    return result.rows[0] ?? null;
  } catch (error) { await client.query('ROLLBACK'); throw error; }
  finally { client.release(); }
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
}

async function deliver(item) {
  if (!process.env.RESEND_API_KEY || !process.env.FROM_EMAIL || !process.env.ACCESS_TOKEN_SECRET || !process.env.PUBLIC_BASE_URL) {
    throw new Error('Email provider, access-token secret, and public base URL must be configured.');
  }
  const subscriptionDelivery = item.template === 'subscription-access' && item.payload?.subscriptionId;
  const purchaseDelivery = item.template === 'course-access' && item.payload?.orderId;
  if (!subscriptionDelivery && !purchaseDelivery) throw new Error('Unsupported email outbox template or missing access reference.');
  const now = Math.floor(Date.now() / 1000);
  const expiresAt = subscriptionDelivery && Number.isInteger(item.payload.accessUntil)
    ? Math.min(now + 86400, item.payload.accessUntil)
    : now + 86400;
  if (expiresAt <= now) throw new Error('Subscription billing period has ended; no access link was issued.');
  const token = createAccessToken({
    ...(subscriptionDelivery ? { subscriptionId: item.payload.subscriptionId } : { orderId: item.payload.orderId }),
    email: item.recipient,
    expiresAt
  }, process.env.ACCESS_TOKEN_SECRET);
  const baseUrl = process.env.PUBLIC_BASE_URL.endsWith('/') ? process.env.PUBLIC_BASE_URL.slice(0, -1) : process.env.PUBLIC_BASE_URL;
  const accessUrl = `${baseUrl}/account?token=${encodeURIComponent(token)}`;
  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json', 'Idempotency-Key': item.delivery_key },
    body: JSON.stringify({
      from: process.env.FROM_EMAIL, to: [item.recipient],
      subject: subscriptionDelivery ? 'Your Hyperfya subscription access link' : 'Your Hyperfya purchase access link',
      html: `<p>Your ${subscriptionDelivery ? 'subscription' : 'payment'} has been recorded.</p><p><a href="${escapeHtml(accessUrl)}">Open your Hyperfya access</a></p><p>This secure link expires ${subscriptionDelivery ? 'at the end of the current billing period or within 24 hours, whichever comes first' : 'in 24 hours'}. Keep it private.</p>`
    }),
    signal: AbortSignal.timeout(10000)
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(`Resend rejected delivery: HTTP ${response.status}`);
  await pool.query("UPDATE email_outbox SET status='sent',provider_message_id=$1,sent_at=now(),locked_until=NULL,updated_at=now() WHERE id=$2", [body.id ?? null, item.id]);
}

async function run() {
  try {
    for (;;) {
      const item = await claimOne();
      if (!item) break;
      try { await deliver(item); }
      catch (error) {
        const delaySeconds = Math.min(3600, 30 * (2 ** Math.min(item.attempts, 7)));
        await pool.query(
          "UPDATE email_outbox SET status='failed',last_error=$1,available_at=now()+($2::text||' seconds')::interval,locked_until=NULL,updated_at=now() WHERE id=$3",
          [String(error.message).slice(0,500), delaySeconds, item.id]
        );
      }
    }
  } finally { await pool.end(); }
}
run().catch((error) => { console.error(error); process.exitCode = 1; });
