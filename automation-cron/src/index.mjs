export async function runAutomationWorker(env, fetchImpl = globalThis.fetch) {
  const endpoint = env?.HYPERFYA_AUTOMATION_WORKER_URL;
  const secret = env?.HYPERFYA_AUTOMATION_WORKER_SECRET;
  if (typeof secret !== 'string' || secret.length < 32) {
    throw new Error('HYPERFYA_AUTOMATION_WORKER_SECRET must be configured as a 32-character minimum secret.');
  }

  let url;
  try {
    url = new URL(endpoint);
  } catch {
    throw new Error('HYPERFYA_AUTOMATION_WORKER_URL must be a valid HTTPS URL.');
  }
  if (url.origin !== 'https://auth.hyperfya.com'
    || url.pathname !== '/api/internal/automation/run'
    || url.username || url.password || url.search || url.hash) {
    throw new Error('HYPERFYA_AUTOMATION_WORKER_URL must target the approved HTTPS auth origin and internal automation route.');
  }

  const limit = Number(env.HYPERFYA_AUTOMATION_BATCH_SIZE ?? 2);
  if (!Number.isInteger(limit) || limit < 1 || limit > 2) {
    throw new Error('HYPERFYA_AUTOMATION_BATCH_SIZE must be an integer between 1 and 2.');
  }

  const response = await fetchImpl(url.toString(), {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(90_000),
    headers: {
      Authorization: `Bearer ${secret}`,
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store'
    },
    body: JSON.stringify({ limit })
  });

  const result = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error(`Internal automation endpoint returned HTTP ${response.status}.`);
  }

  // Match the actual route response: { claimed, drafted, assessed, sent, skipped, failed }.
  // The route does not wrap this object in an { ok: true } envelope.
  const counters = ['claimed', 'drafted', 'assessed', 'sent', 'skipped', 'failed'];
  if (!result || typeof result !== 'object' || Array.isArray(result)
    || counters.some((key) => !Number.isSafeInteger(result[key]) || result[key] < 0)) {
    throw new Error('Internal automation endpoint returned an invalid response.');
  }

  return { ok: true, ...Object.fromEntries(counters.map((key) => [key, result[key]])) };
}

export default {
  async fetch() {
    return new Response('Not Found', { status: 404 });
  },

  async scheduled(_controller, env) {
    const result = await runAutomationWorker(env);
    console.log('Hyperfya automation batch completed.', result);
    return result;
  }
};
