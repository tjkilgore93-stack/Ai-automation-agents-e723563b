export async function consumeRateLimit(pool, { key, limit, windowSeconds }) {
  if (typeof key !== 'string' || !key || !Number.isInteger(limit) || limit < 1 || !Number.isInteger(windowSeconds) || windowSeconds < 1) {
    throw new TypeError('A rate-limit key, positive limit, and positive window are required.');
  }
  const result = await pool.query(
    `INSERT INTO rate_limit_buckets(bucket_key,window_started_at,request_count)
     VALUES($1,now(),1)
     ON CONFLICT(bucket_key) DO UPDATE SET
       request_count=CASE
         WHEN rate_limit_buckets.window_started_at <= now() - ($2 * interval '1 second') THEN 1
         ELSE rate_limit_buckets.request_count + 1
       END,
       window_started_at=CASE
         WHEN rate_limit_buckets.window_started_at <= now() - ($2 * interval '1 second') THEN now()
         ELSE rate_limit_buckets.window_started_at
       END,
       updated_at=now()
     RETURNING request_count,
       GREATEST(1,CEIL(EXTRACT(EPOCH FROM (window_started_at + ($2 * interval '1 second') - now())))::integer) AS retry_after_seconds`,
    [key, windowSeconds]
  );
  const count = Number(result.rows[0].request_count);
  return { allowed: count <= limit, remaining: Math.max(0, limit - count), retryAfterSeconds: Number(result.rows[0].retry_after_seconds) };
}
