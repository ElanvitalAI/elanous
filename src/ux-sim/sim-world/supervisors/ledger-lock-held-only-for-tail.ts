// LEDGER-LOCK-HELD-ONLY-FOR-TAIL — large synthetic ledger and interleaved independent writers; no live devices.
import assert from 'node:assert/strict';
import { existsSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { writeHost } from '../../../resource-ledger/host-registry.js';
import { readResourceLedger, recordWorldEventsWith } from '../../../resource-ledger/resource-ledger.js';
import type { WorldLedgerEvent } from '../../../resource-ledger/resource-ledger.js';
import type { SimWorldScenario } from '../types.js';

const at = '2026-12-23T00:00:00.000Z';
const actor = (id: string): WorldLedgerEvent => ({ event: 'world-actor', at, by: 'sim', actor: {
  id: `host:${id}`, kind: 'host', mode: 'owner', host: id, meta: { tags: ['role:synthetic'] },
} });

async function observer(lock: string): Promise<{ worker: Worker; held: Promise<number> }> {
  const worker = new Worker(new URL('./ledger-lock-held-only-for-tail.worker.ts', import.meta.url), { workerData: lock });
  let ready!: () => void;
  const started = new Promise<void>(resolve => { ready = resolve; });
  const held = new Promise<number>((resolve, reject) => {
    worker.on('message', (message: { ready?: boolean; heldMs?: number }) => {
      if (message.ready) ready();
      if (message.heldMs !== undefined) resolve(message.heldMs);
    });
    worker.on('error', reject);
  });
  await started;
  return { worker, held };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LEDGER-LOCK-HELD-ONLY-FOR-TAIL',
  title: 'Ledger writers hold the lock only for the appended tail',
  async run(ctx) {
    const ledger = join(ctx.universeRoot, 'large-events.jsonl');
    const pad = 'x'.repeat(999_900);
    const row = JSON.stringify({ event: 'train-worker-policy', at,
      policy: { minWorkers: 1, maxWorkers: 4, scaleDownCpuPercent: 70, scaleUpCpuPercent: 30, gateReserveWorkers: 1 }, padding: pad }) + '\n';
    // Physical bytes, not a mocked file length or a simulated delay.
    writeFileSync(ledger, row.repeat(Math.ceil(116 * 1024 * 1024 / Buffer.byteLength(row))));
    const bytes = statSync(ledger).size;
    assert.ok(bytes >= 116 * 1024 * 1024, `ledger must contain at least 116 MiB, got ${bytes}`);
    const { worker, held } = await observer(`${ledger}.lock`);
    let result;
    try {
      result = writeHost({ op: 'add', host: 'synthetic-a', by: 'GUARDIAN', reason: 'synthetic',
        addTags: ['cloud:local'] }, { ledgerPath: ledger, now: new Date(at),
          // Hold a measurable probe interval inside the REAL lock; the observer runs on another thread.
          guard: () => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25); return true; } });
      const heldMs = await Promise.race([held, new Promise<number>((_, reject) => setTimeout(() => reject(new Error('lock observer timed out')), 4000))]);
      ctx.recorder.event('lock-duration', { bytes, heldMs, result: result.result });
      assert.equal(result.result, 'applied');
      assert.ok(heldMs < 1000, `116 MiB ledger lock held ${heldMs}ms, expected below 1000ms`);
      assert.ok(readResourceLedger(ledger).some(e => e.event === 'world-actor' && e.actor.id === 'host:synthetic-a'));
      const repeated = writeHost({ op: 'add', host: 'synthetic-a', by: 'GUARDIAN', reason: 'synthetic',
        addTags: ['cloud:local'] }, { ledgerPath: ledger, now: new Date(at) });
      assert.equal(repeated.result, 'noop');
      assert.equal(readResourceLedger(ledger).filter(e => e.event === 'world-actor' && e.actor.id === 'host:synthetic-a').length, 1);
    } finally { await worker.terminate(); }

    const concurrent = join(ctx.universeRoot, 'interleaved-events.jsonl');
    writeFileSync(concurrent, `${JSON.stringify(actor('seed'))}\n`);
    let firstSawSeed = false;
    let secondSawFirst = false;
    let firstSawSecond = false;
    recordWorldEventsWith(concurrent, prefix => {
      // Another actual writer commits after the first read, before its lock. It must see the first writer's prefix.
      recordWorldEventsWith(concurrent, events => {
        secondSawFirst = events.some(e => e.event === 'world-actor' && e.actor.id === 'host:seed');
        return [actor('second')];
      });
      return prefix;
    }, (prefix, tail) => {
      firstSawSeed = prefix.some(e => e.event === 'world-actor' && e.actor.id === 'host:seed');
      firstSawSecond = tail.some(e => e.event === 'world-actor' && e.actor.id === 'host:second');
      return firstSawSecond ? [] : [actor('first')];
    });
    const ids = readResourceLedger(concurrent).filter(e => e.event === 'world-actor').map(e => e.actor.id);
    assert.deepEqual([firstSawSeed, secondSawFirst, firstSawSecond], [true, true, true]);
    assert.deepEqual(ids, ['host:seed', 'host:second']);
    assert.equal(existsSync(`${concurrent}.lock`), false);
    ctx.recorder.event('interleaved-writers', { ids, firstSawSecond, secondSawFirst });
    return { ok: true };
  },
}];
