// REVIEW-CAP-STALE-HOLD — exercise real review admissions with guardian snapshots in an isolated state root.
import { strict as assert } from 'node:assert';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { ReviewSlotLedger } from '../../../agent-substrate/review-runner-guard.js';
import { stageSlotsSnapshotPath } from '../../../kit/stage-slots/live.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REVIEW-CAP-STALE-HOLD',
  title: 'Hold the last judged review cap until stale hold expires',
  async run({ universeRoot }) {
    const now = Date.parse('2026-12-24T12:00:00Z');
    const stateRoot = join(universeRoot, 'review-cap');
    const snapshot = stageSlotsSnapshotPath(stateRoot);
    mkdirSync(dirname(snapshot), { recursive: true });
    const write = (ageMs: number, cap: unknown) => writeFileSync(snapshot, JSON.stringify({ at: new Date(now - ageMs).toISOString(), stages: { review: { cap } } }));
    const ledger = new ReviewSlotLedger({ root: join(stateRoot, 'slots'), stateRoot, now: () => now, host: 'sim-host', pid: 42, pidAlive: () => true });
    const ask = (n: number) => ({ pr: String(n), head: 'a'.repeat(40), seat: 'sim', engine: 'sim' });
    write(22 * 60_000, 8);
    for (let n = 1; n <= 8; n++) assert.equal(ledger.acquire(ask(n)).status, 'acquired', `review ${n}`);
    assert.equal(ledger.acquire(ask(9)).status, 'cap-full');
    assert.equal(ledger.acquire(ask(1)).status, 'already-reviewing');
    write(60 * 60_000, 8); assert.deepEqual(ledger.cap(), { cap: 8 });
    write(60 * 60_000 + 1, 8); assert.deepEqual(ledger.cap(), { cap: 2 });
    write(-120_000, 8); assert.deepEqual(ledger.cap(), { cap: 2 });
    write(22 * 60_000, 99); assert.deepEqual(ledger.cap(), { cap: 8 });
    write(22 * 60_000, 0); assert.deepEqual(ledger.cap(), { cap: 2 });
    writeFileSync(snapshot, '{broken'); assert.deepEqual(ledger.cap(), { cap: 2 });
    return { ok: true };
  },
}];
