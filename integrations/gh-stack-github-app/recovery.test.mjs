import test from 'node:test';
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const fixture = fileURLToPath(new URL('./recovery-fixture.mjs', import.meta.url));
const start = 1000;
const expiry = start + 120000;
function sandbox(t) {
  const directory = mkdtempSync(join(tmpdir(), 'hf-webhook-recovery-'));
  const children = new Set();
  const exitPromises = [];
  t.after(async () => {
    for (const child of children) child.kill('SIGKILL');
    await Promise.allSettled(exitPromises);
    rmSync(directory, { recursive: true, force: true });
  });
  function spawn(mode, clock, label, pr = 7) {
    const child = fork(fixture, [directory, mode, String(clock), label, String(pr)],
      { stdio: ['ignore', 'ignore', 'pipe', 'ipc'], execArgv: [], env: { PATH: process.env.PATH || '', LANG: 'C.UTF-8' } });
    children.add(child);
    let stderr = '';
    child.stderr.on('data', data => { stderr += data; });
    const messages = [];
    const waiters = [];
    let exit;
    child.on('message', message => {
      messages.push(message);
      const i = waiters.findIndex(w => w.type === message.type);
      if (i >= 0) waiters.splice(i, 1)[0].resolve(message);
    });
    const exited = new Promise(resolve => {
      child.once('exit', (code, signal) => {
        exit = { code, signal };
        children.delete(child);
        for (const w of waiters.splice(0)) w.reject(new Error('Fixture exited before ' + w.type + ': ' + JSON.stringify(exit) + ' ' + stderr));
        resolve(exit);
      });
      child.once('error', error => {
        children.delete(child);
        for (const w of waiters.splice(0)) w.reject(error);
        resolve({ error: error.message });
      });
    });
    exitPromises.push(exited);
    function wait(type) {
      const existing = messages.find(m => m.type === type);
      if (existing) return Promise.resolve(existing);
      if (exit) return Promise.reject(new Error('Fixture already exited: ' + JSON.stringify(exit)));
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          child.kill('SIGKILL');
          reject(new Error('Timed out awaiting ' + type + ': ' + stderr));
        }, 15000);
        waiters.push({ type, resolve: m => { clearTimeout(timer); resolve(m); }, reject: e => { clearTimeout(timer); reject(e); } });
      });
    }
    return { child, wait, exited };
  }
  async function run(mode, clock, label, pr) {
    const worker = spawn(mode, clock, label, pr);
    const result = await worker.wait('result');
    assert.deepEqual(await worker.exited, { code: 0, signal: null });
    return result;
  }
  function counts() {
    const provider = new DatabaseSync(join(directory, 'provider.sqlite'), { readOnly: true });
    try {
      const count = kind => provider.prepare('SELECT count(*) n FROM calls WHERE kind=?').get(kind).n;
      return { postAttempts: count('post-attempt'), reviews: provider.prepare('SELECT count(*) n FROM reviews').get().n,
        tokens: count('token'), lists: count('list') };
    } finally { provider.close(); }
  }
  return { spawn, run, counts };
}
const action = result => JSON.parse(result.body).action;

test('HF-EVAL-005/009: SIGKILL after provider commit; busy before lease expiry; reconciliation after expiry; replay denied', { timeout: 45000 }, async t => {
  const f = sandbox(t);
  const first = f.spawn('pause_after_commit', start, 'first');
  assert.equal((await first.wait('checkpoint')).phase, 'after-provider-commit');
  assert.equal(f.counts().reviews, 1);
  first.child.kill('SIGKILL');
  assert.deepEqual(await first.exited, { code: null, signal: 'SIGKILL' });
  assert.equal((await f.run('normal', start + 1, 'busy')).status, 503);
  assert.deepEqual(f.counts(), { postAttempts: 1, reviews: 1, tokens: 1, lists: 1 });
  const reconciled = await f.run('normal', expiry, 'reconcile');
  assert.equal(reconciled.status, 200);
  assert.equal(action(reconciled), 'already-commented');
  const replay = await f.run('normal', expiry + 1, 'replay');
  assert.equal(action(replay), 'already-processed');
  assert.deepEqual(f.counts(), { postAttempts: 1, reviews: 1, tokens: 2, lists: 2 });
});

test('HF-EVAL-009: unknown transport outcome with absent marker fails closed, including repeated retries', { timeout: 45000 }, async t => {
  const f = sandbox(t);
  assert.match((await f.run('lose_without_commit', start, 'first')).error, /unknown transport outcome/);
  assert.deepEqual(f.counts(), { postAttempts: 1, reviews: 0, tokens: 1, lists: 1 });
  for (const [i, clock] of [start + 1, expiry, expiry + 1].entries()) {
    const retry = await f.run('normal', clock, 'retry-' + i);
    assert.match(retry.error, /manual reconciliation/);
  }
  assert.deepEqual(f.counts(), { postAttempts: 1, reviews: 0, tokens: 4, lists: 4 });
});

test('HF-EVAL-009: committed effect temporarily hidden by upstream read; no blind retry and later reconciliation', { timeout: 45000 }, async t => {
  const f = sandbox(t);
  const first = f.spawn('pause_after_commit', start, 'first');
  await first.wait('checkpoint');
  first.child.kill('SIGKILL');
  assert.deepEqual(await first.exited, { code: null, signal: 'SIGKILL' });
  assert.match((await f.run('hide_marker', expiry, 'stale-read')).error, /manual reconciliation/);
  assert.equal(f.counts().postAttempts, 1);
  assert.equal(action(await f.run('normal', expiry + 1, 'fresh-read')), 'already-commented');
  assert.deepEqual(f.counts(), { postAttempts: 1, reviews: 1, tokens: 3, lists: 3 });
});

test('HF-EVAL-005: independent overlapping worker processes admit only one external effect', { timeout: 45000 }, async t => {
  const f = sandbox(t);
  const first = f.spawn('pause_before_commit', start, 'first');
  assert.equal((await first.wait('checkpoint')).phase, 'before-provider-commit');
  const competitors = await Promise.all([1,2,3].map(i => f.run('normal', start + i, 'race-' + i)));
  assert.deepEqual(competitors.map(r => r.status), [503,503,503]);
  assert.deepEqual(f.counts(), { postAttempts: 1, reviews: 0, tokens: 1, lists: 1 });
  first.child.send('continue');
  assert.equal((await first.wait('result')).status, 201);
  assert.deepEqual(await first.exited, { code: 0, signal: null });
  assert.equal(action(await f.run('normal', start + 4, 'replay')), 'already-processed');
  assert.deepEqual(f.counts(), { postAttempts: 1, reviews: 1, tokens: 1, lists: 1 });
});

test('HF-EVAL-009: completion committed but acknowledgement lost; retry observes completed reservation', { timeout: 45000 }, async t => {
  const f = sandbox(t);
  assert.match((await f.run('completion_ack_lost', start, 'first')).error, /acknowledgement lost/);
  assert.equal(action(await f.run('normal', expiry, 'retry')), 'already-processed');
  assert.deepEqual(f.counts(), { postAttempts: 1, reviews: 1, tokens: 1, lists: 1 });
});

test('HF-EVAL-005: independent pull requests use distinct reservation namespaces', { timeout: 45000 }, async t => {
  const f = sandbox(t);
  assert.equal((await f.run('normal', start, 'first', 7)).status, 201);
  assert.equal((await f.run('normal', start, 'second', 8)).status, 201);
  assert.equal(action(await f.run('normal', expiry, 'replay-7', 7)), 'already-processed');
  assert.equal(action(await f.run('normal', expiry, 'replay-8', 8)), 'already-processed');
  assert.deepEqual(f.counts(), { postAttempts: 2, reviews: 2, tokens: 2, lists: 2 });
});

test('HF-EVAL-005: simultaneous subprocess reservation race admits at most one external effect', { timeout: 45000 }, async t => {
  const f = sandbox(t);
  const results = await Promise.all([1,2,3,4].map(i => f.run('normal', start, 'simultaneous-' + i)));
  assert.equal(results.filter(r => r.status === 201).length, 1);
  assert.ok(results.every(r => [201,200,503].includes(r.status)), JSON.stringify(results));
  assert.equal(f.counts().postAttempts, 1);
  assert.equal(f.counts().reviews, 1);
  assert.equal(action(await f.run('normal', expiry, 'final-replay')), 'already-processed');
});

test('HF-EVAL-005/009: original writer outlives lease; reclaimed uncertain reservation cannot dispatch another write', { timeout: 45000 }, async t => {
  const f = sandbox(t);
  const first = f.spawn('pause_before_commit', start, 'slow-original');
  assert.equal((await first.wait('checkpoint')).phase, 'before-provider-commit');
  assert.match((await f.run('normal', expiry, 'reclaimed')).error, /manual reconciliation/);
  assert.equal(f.counts().postAttempts, 1);
  first.child.send('continue');
  assert.match((await first.wait('result')).error, /Completion failed/);
  assert.deepEqual(await first.exited, { code: 0, signal: null });
  assert.equal(action(await f.run('normal', expiry + 1, 'reconcile')), 'already-commented');
  assert.deepEqual(f.counts(), { postAttempts: 1, reviews: 1, tokens: 3, lists: 3 });
});

test('HF-EVAL-009: unrelated app marker cannot prove an uncertain write succeeded', { timeout: 45000 }, async t => {
  const f = sandbox(t);
  assert.match((await f.run('lose_without_commit', start, 'first')).error, /unknown transport outcome/);
  const unrelated = await f.run('foreign_marker', expiry, 'foreign-marker');
  assert.match(unrelated.error, /manual reconciliation/);
  const stillUncertain = await f.run('normal', expiry + 1, 'retry');
  assert.match(stillUncertain.error, /manual reconciliation/);
  assert.deepEqual(f.counts(), { postAttempts: 1, reviews: 0, tokens: 3, lists: 3 });
});
