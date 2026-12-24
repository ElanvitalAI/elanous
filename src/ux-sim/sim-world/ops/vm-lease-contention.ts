// Real processes and the actual filesystem lock are required for this contract.
// A FIFO stalls the first operation's receipt write while its ledger lock is held.
import { strict as assert } from 'node:assert';
import { spawn } from 'node:child_process';
import { closeSync, constants, openSync, readFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { emptyFakeVmState, fakeVmCloud } from '../../../res-graphs/vm-lease-fake.js';
import { loadVmLeases, loadVmPolicy, requestVm, tickVmLeases } from '../../../res-graphs/vm-lease.js';

const now = new Date('2026-12-21T00:00:00.000Z');
const until = '2026-12-21T03:00:00.000Z';
const modulePath = join(import.meta.dir, '../../../res-graphs/vm-lease.ts');
const childCode = `
const { extendVmLease, requestVmStop, loadVmPolicy } = await import(${JSON.stringify(modulePath)});
const [root, id, op] = process.argv.slice(1);
try {
  const now = new Date('2026-12-21T00:00:00.000Z');
  const result = op === 'extend' ? extendVmLease(root, loadVmPolicy(), id, '2026-12-21T03:00:00.000Z', now) : requestVmStop(root, id, now);
  console.log(JSON.stringify({ result }));
} catch (error) { console.log(JSON.stringify({ error: error.code || error.message })); }
`;

function launch(root: string, id: string, op: 'extend' | 'stop') {
  const child = spawn(process.execPath, ['-e', childCode, root, id, op], { stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '', err = '';
  child.stdout.setEncoding('utf8').on('data', chunk => { out += chunk; });
  child.stderr.setEncoding('utf8').on('data', chunk => { err += chunk; });
  const result = new Promise<{ result?: any; error?: string }>((resolve, reject) => {
    child.on('error', reject);
    child.on('close', code => {
      if (code !== 0) return reject(new Error(`child ${op} exited ${code}: ${err}`));
      try { resolve(JSON.parse(out)); } catch { reject(new Error(`invalid child output: ${out} ${err}`)); }
    });
  });
  // A failed assertion may kill a still-running child; its eventual rejection is observed.
  void result.catch(() => {});
  return { child, result };
}

async function bounded<T>(promise: Promise<T>, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([promise, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`timed out waiting for ${what}`)), 15_000);
    })]);
  } finally { if (timer) clearTimeout(timer); }
}

/** Run one ordered overlap against an isolated root; failures reject the simulator scene. */
export async function exerciseVmLeaseContention(root: string, first: 'extend' | 'stop'): Promise<void> {
  const children: ReturnType<typeof launch>[] = [];
  let reader: number | undefined;
  try {
    const policy = loadVmPolicy();
    const cloud = fakeVmCloud(emptyFakeVmState());
    const secrets = new Map<string, string>();
    const requested = requestVm(root, policy, { provider: 'azure', os: 'windows11', ttlMin: 120, reason: 'contention test', requester: 'OP', subscription: cloud.subscription(), egressIp: cloud.egressIp() }, now);
    assert.equal(requested.ok, true);
    if (!requested.ok) throw new Error(requested.message);
    tickVmLeases(root, { cloud, policy, now: () => now, card: () => {}, secrets: {
      set: (id, value) => { secrets.set(id, value); }, get: id => secrets.get(id), delete: id => { secrets.delete(id); },
    } });
    assert.equal(loadVmLeases(root)[0]?.state, 'active');
    const fifo = join(root, 'receipts.jsonl');
    unlinkSync(fifo);
    const mkfifo = spawn('mkfifo', [fifo], { stdio: 'ignore' });
    const fifoStatus = await bounded(new Promise<number | null>((resolve, reject) => {
      mkfifo.on('error', reject); mkfifo.on('close', resolve);
    }), 'mkfifo');
    assert.equal(fifoStatus, 0, 'mkfifo failed');
    const holder = launch(root, requested.lease.id, first);
    children.push(holder);
    // Poll for a synchronization event; time only bounds a broken test, never success.
    const deadline = Date.now() + 10_000;
    for (;;) {
      try {
        const owner = JSON.parse(readFileSync(join(root, 'leases.lock', 'owner.json'), 'utf8'));
        if (owner.pid === holder.child.pid) break;
      } catch { /* owner has not been written yet */ }
      if (holder.child.exitCode !== null || Date.now() > deadline) throw new Error(`holder ${first} did not acquire ledger lock`);
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    const second = first === 'extend' ? 'stop' : 'extend';
    const contender = launch(root, requested.lease.id, second);
    children.push(contender);
    assert.deepEqual(await bounded(contender.result, `${second} contention`), { error: 'LEASE_LOCK_CONTENTION' });
    reader = openSync(fifo, constants.O_RDONLY | constants.O_NONBLOCK);
    const held = await bounded(holder.result, `${first} completion`);
    if (first === 'extend') assert.equal(held.result.ok, true);
    else assert.equal(held.result.stopReason, 'requester');
    closeSync(reader); reader = undefined;
    unlinkSync(fifo);
    const retry = launch(root, requested.lease.id, second);
    children.push(retry);
    const retried = await bounded(retry.result, `${second} retry`);
    if (first === 'extend') assert.equal(retried.result.stopReason, 'requester');
    else { assert.equal(retried.result.ok, false); assert.equal(retried.result.code, 'stop-requested'); }
    const row = loadVmLeases(root)[0]!;
    assert.equal(row.stopRequestedAt, now.toISOString());
    assert.equal(row.expiresAt, first === 'extend' ? until : '2026-12-21T02:00:00.000Z');
  } finally {
    if (reader !== undefined) closeSync(reader);
    for (const { child } of children) if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await Promise.allSettled(children.map(({ result }) => result));
  }
}
