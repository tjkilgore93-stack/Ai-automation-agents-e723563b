export async function processStripeEvent(pool, event) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const claimed = await client.query(
      'INSERT INTO stripe_events(event_id,event_type,event_created_at) VALUES($1,$2,to_timestamp($3)) ON CONFLICT DO NOTHING RETURNING event_id',
      [event.id, event.type, event.created]
    );
    if (claimed.rowCount === 0) {
      await client.query('COMMIT');
      return { duplicate: true };
    }

    const object = event.data?.object ?? {};
    const paymentIntentForLock = typeof object.payment_intent === 'string'
      ? object.payment_intent
      : null;
    if (paymentIntentForLock && (
      event.type === 'checkout.session.completed'
      || event.type === 'checkout.session.async_payment_succeeded'
      || event.type === 'charge.refunded'
      || event.type === 'charge.dispute.created'
    )) {
      // Serialize checkout and reversal transactions for the same payment intent.
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [paymentIntentForLock]);
    }
    if (event.type === 'checkout.session.completed' || event.type === 'checkout.session.async_payment_succeeded') {
      if (object.mode === 'payment') {
        const paid = object.payment_status === 'paid' || object.payment_status === 'no_payment_required';
        const email = String(object.customer_details?.email || object.customer_email || '').trim().toLowerCase();
        if (paid && object.id && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
          const order = await client.query(
            `INSERT INTO orders(checkout_session_id,payment_intent_id,customer_email,amount_total,currency,payment_status,status,last_event_created)
             VALUES($1,$2,$3,$4,$5,$6,'paid',to_timestamp($7))
             ON CONFLICT(checkout_session_id) DO UPDATE SET
               payment_intent_id=COALESCE(EXCLUDED.payment_intent_id,orders.payment_intent_id),
               customer_email=CASE WHEN EXCLUDED.customer_email <> 'unknown' THEN EXCLUDED.customer_email ELSE orders.customer_email END,
               amount_total=COALESCE(EXCLUDED.amount_total,orders.amount_total),currency=COALESCE(EXCLUDED.currency,orders.currency),
               payment_status='paid',status='paid',updated_at=now(),last_event_created=EXCLUDED.last_event_created
             WHERE orders.status NOT IN ('refunded','disputed') AND (orders.last_event_created IS NULL OR EXCLUDED.last_event_created >= orders.last_event_created)
             RETURNING id,customer_email`,
            [object.id, typeof object.payment_intent === 'string' ? object.payment_intent : null, email, object.amount_total ?? null, object.currency ?? null, object.payment_status, event.created]
          );
          if (order.rowCount) {
            const reversal = typeof object.payment_intent === 'string'
              ? await client.query(
                'SELECT status FROM payment_reversals WHERE payment_intent_id=$1 AND event_created_at >= to_timestamp($2)',
                [object.payment_intent, event.created]
              )
              : { rows: [] };
            if (reversal.rows[0]) {
              await client.query(
                'UPDATE orders SET status=$1,updated_at=now() WHERE id=$2',
                [reversal.rows[0].status, order.rows[0].id]
              );
            } else {
              await client.query(
                "INSERT INTO entitlements(order_id,status) VALUES($1,'active') ON CONFLICT(order_id) DO UPDATE SET status='active',revoked_at=NULL,revoke_reason=NULL",
                [order.rows[0].id]
              );
              await client.query(
                "INSERT INTO email_outbox(delivery_key,recipient,template,payload) VALUES($1,$2,'course-access',$3::jsonb) ON CONFLICT(delivery_key) DO NOTHING",
                [`course-access:${object.id}`, email, JSON.stringify({ orderId: order.rows[0].id, checkoutSessionId: object.id })]
              );
            }
          }
        }
      }
    } else if (event.type === 'checkout.session.async_payment_failed') {
      if (object.id && object.mode === 'payment') {
        await client.query(
          "INSERT INTO orders(checkout_session_id,customer_email,payment_status,status,last_event_created) VALUES($1,$2,'unpaid','failed',to_timestamp($3)) ON CONFLICT(checkout_session_id) DO UPDATE SET payment_status='unpaid',status='failed',updated_at=now(),last_event_created=EXCLUDED.last_event_created WHERE orders.status NOT IN ('paid','refunded','disputed') AND (orders.last_event_created IS NULL OR EXCLUDED.last_event_created >= orders.last_event_created)",
          [object.id, String(object.customer_details?.email || object.customer_email || 'unknown').trim().toLowerCase(), event.created]
        );
      }
    } else if (event.type.startsWith('customer.subscription.')) {
      await client.query(
        `INSERT INTO subscriptions(stripe_subscription_id,stripe_customer_id,customer_email,status,cancel_at_period_end,current_period_end,last_event_created)
         VALUES($1,$2,$3,$4,$5,CASE WHEN $6::bigint IS NULL THEN NULL ELSE to_timestamp($6) END,to_timestamp($7))
         ON CONFLICT(stripe_subscription_id) DO UPDATE SET
           stripe_customer_id=COALESCE(EXCLUDED.stripe_customer_id,subscriptions.stripe_customer_id),
           customer_email=COALESCE(EXCLUDED.customer_email,subscriptions.customer_email),
           cancel_at_period_end=EXCLUDED.cancel_at_period_end,
           status=EXCLUDED.status,current_period_end=EXCLUDED.current_period_end,
           last_event_created=EXCLUDED.last_event_created,updated_at=now()
         WHERE subscriptions.last_event_created IS NULL OR EXCLUDED.last_event_created > subscriptions.last_event_created`,
        [object.id, object.customer ?? null, object.metadata?.customer_email ?? null, object.status ?? 'unknown', object.cancel_at_period_end === true, object.current_period_end ?? null, event.created]
      );
      await client.query(
        `INSERT INTO subscription_entitlements(stripe_subscription_id,status,access_until)
         SELECT stripe_subscription_id,
           CASE WHEN status IN ('active','trialing') THEN 'active' ELSE 'revoked' END,
           current_period_end
         FROM subscriptions WHERE stripe_subscription_id=$1
         ON CONFLICT(stripe_subscription_id) DO UPDATE SET
           status=EXCLUDED.status,access_until=EXCLUDED.access_until,updated_at=now()`,
        [object.id]
      );
      const current = await client.query(
        'SELECT customer_email,status,current_period_end FROM subscriptions WHERE stripe_subscription_id=$1',
        [object.id]
      );
      const subscription = current.rows[0];
      if (subscription && subscription.customer_email && ['active','trialing'].includes(subscription.status)) {
        const accessUntil = subscription.current_period_end
          ? Math.floor(new Date(subscription.current_period_end).getTime() / 1000)
          : Math.floor(Date.now() / 1000) + 86400;
        if (accessUntil > Math.floor(Date.now() / 1000)) {
          await client.query(
            "INSERT INTO email_outbox(delivery_key,recipient,template,payload) VALUES($1,$2,'subscription-access',$3::jsonb) ON CONFLICT(delivery_key) DO NOTHING",
            ['subscription-access:' + object.id + ':' + accessUntil, subscription.customer_email, JSON.stringify({ subscriptionId: object.id, accessUntil })]
          );
        }
      }
    } else if (event.type === 'invoice.paid' || event.type === 'invoice.payment_failed') {
      const subscriptionId = typeof object.subscription === 'string' ? object.subscription : object.parent?.subscription_details?.subscription ?? null;
      const invoiceStatus = event.type === 'invoice.paid' ? 'paid' : 'payment_failed';
      await client.query(
        'INSERT INTO invoice_events(stripe_event_id,stripe_invoice_id,stripe_subscription_id,status,event_created_at) VALUES($1,$2,$3,$4,to_timestamp($5))',
        [event.id, object.id, subscriptionId, invoiceStatus, event.created]
      );
      await client.query(
        `INSERT INTO stripe_invoices(stripe_invoice_id,stripe_subscription_id,stripe_customer_id,status,amount_due,amount_paid,currency,attempt_count,next_payment_attempt,period_start,period_end,last_event_created)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8,CASE WHEN $9::bigint IS NULL THEN NULL ELSE to_timestamp($9) END,CASE WHEN $10::bigint IS NULL THEN NULL ELSE to_timestamp($10) END,CASE WHEN $11::bigint IS NULL THEN NULL ELSE to_timestamp($11) END,to_timestamp($12))
         ON CONFLICT(stripe_invoice_id) DO UPDATE SET
           stripe_subscription_id=COALESCE(EXCLUDED.stripe_subscription_id,stripe_invoices.stripe_subscription_id),
           stripe_customer_id=COALESCE(EXCLUDED.stripe_customer_id,stripe_invoices.stripe_customer_id),
           status=EXCLUDED.status,amount_due=EXCLUDED.amount_due,amount_paid=EXCLUDED.amount_paid,currency=EXCLUDED.currency,
           attempt_count=EXCLUDED.attempt_count,next_payment_attempt=EXCLUDED.next_payment_attempt,period_start=EXCLUDED.period_start,period_end=EXCLUDED.period_end,
           last_event_created=EXCLUDED.last_event_created,updated_at=now()
         WHERE stripe_invoices.last_event_created IS NULL OR EXCLUDED.last_event_created > stripe_invoices.last_event_created`,
        [object.id, subscriptionId, object.customer ?? null, invoiceStatus, object.amount_due ?? null, object.amount_paid ?? null, object.currency ?? null, object.attempt_count ?? 0, object.next_payment_attempt ?? null, object.period_start ?? null, object.period_end ?? null, event.created]
      );
    } else if (event.type === 'charge.refunded' || event.type === 'charge.dispute.created') {
      const paymentIntent = object.payment_intent;
      const fullRefund = event.type !== 'charge.refunded' || object.refunded === true
        || (Number.isFinite(object.amount) && Number.isFinite(object.amount_refunded) && object.amount_refunded >= object.amount);
      if (typeof paymentIntent === 'string' && fullRefund) {
        const status = event.type === 'charge.refunded' ? 'refunded' : 'disputed';
        await client.query(
          `INSERT INTO payment_reversals(payment_intent_id,status,event_created_at)
           VALUES($1,$2,to_timestamp($3))
           ON CONFLICT(payment_intent_id) DO UPDATE SET
             status=EXCLUDED.status,event_created_at=EXCLUDED.event_created_at,updated_at=now()
           WHERE payment_reversals.event_created_at <= EXCLUDED.event_created_at`,
          [paymentIntent, status, event.created]
        );
        const affected = await client.query(
          'UPDATE orders SET status=$1,updated_at=now(),last_event_created=to_timestamp($3) WHERE payment_intent_id=$2 AND (last_event_created IS NULL OR last_event_created <= to_timestamp($3)) RETURNING id',
          [status, paymentIntent, event.created]
        );
        if (affected.rowCount) {
          await client.query(
            `UPDATE entitlements SET status='revoked',revoked_at=now(),revoke_reason=$1
             WHERE order_id = ANY($2::uuid[])`,
            [status, affected.rows.map((row) => row.id)]
          );
        }
      }
    }

    await client.query('COMMIT');
    return { duplicate: false };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}
