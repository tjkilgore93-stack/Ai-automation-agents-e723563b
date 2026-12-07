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
  if (url.protocol !== 'https:' || url.pathname !== '/api/internal/automation/run' || url.search || url.hash) {
    throw new Error('HYPERFYA_AUTOMATION_WORKER_URL must target the HTTPS internal automation route.');
  }

  const limit = Number(env.HYPERFYA_AUTOMATION_BATCH_SIZE ?? 5);
  if (!Number.isInteger(limit) || limit < 1 || limit > 10) {
    throw new Error('HYPERFYA_AUTOMATION_BATCH_SIZE must be an integer between 1 and 10.');
  }

  const response = await fetchImpl(url.toString(), {
    method: 'POST',
    signal: AbortSignal.timeout(120_000),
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
  if (!result || result.ok !== true) {
    throw new Error('Internal automation endpoint returned an invalid response.');
  }

  return {
    ok: true,
    claimed: Number(result.claimed || 0),
    drafted: Number(result.drafted || 0),
    assessed: Number(result.assessed || 0),
    sent: Number(result.sent || 0),
    skipped: Number(result.skipped || 0),
    failed: Number(result.failed || 0)
  };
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
