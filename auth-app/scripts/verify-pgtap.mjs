import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

// Strict verifier for the numbered TAP emitted by our SQL suites via psql -XqAt.
// Non-TAP rows are limited to the synthetic JWT fixture values emitted by set_config.
export function verifyPgTap(output, expected) {
  if (!Number.isSafeInteger(expected) || expected < 1) throw new Error('Invalid expected plan');
  let planSeen = false;
  let count = 0;
  for (const raw of output.split(/\r?\n/)) {
    const line = raw;
    if (line === '') continue;
    if (/^(?:authenticated|service_role|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.test(line)) continue;
    if (/^not ok\b/i.test(line) || /^Bail out!/i.test(line)) throw new Error('TAP failure: ' + line);
    if (/#\s*(?:skip|todo)\b/i.test(line)) throw new Error('Skipped or TODO assertion: ' + line);
    if (/^1\.\./.test(line)) {
      if (planSeen || count || line !== '1..' + expected) throw new Error('Invalid or repeated TAP plan: ' + line);
      planSeen = true;
      continue;
    }
    const result = /^ok ([1-9][0-9]*)(?: - .+)?$/.exec(line);
    if (!result) throw new Error('Unexpected TAP output: ' + line);
    if (!planSeen || Number(result[1]) !== count + 1 || count >= expected) throw new Error('Unexpected assertion number: ' + line);
    count++;
  }
  if (!planSeen || count !== expected) throw new Error('Incomplete TAP: expected ' + expected + ', got ' + count);
  return count;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv.length !== 3 || !/^[1-9][0-9]*$/.test(process.argv[2])) throw new Error('Usage: verify-pgtap.mjs EXPECTED < output');
    const expected = Number(process.argv[2]);
    const output = readFileSync(0, 'utf8');
    process.stdout.write(output);
    const count = verifyPgTap(output, expected);
    console.log('PASS: ' + count + ' numbered assertions.');
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
