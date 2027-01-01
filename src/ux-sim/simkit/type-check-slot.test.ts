import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileSlotPorts, loadTscRadiusPolicy } from '../../kit/tsc-radius/live.js';
import { withTypeCheckSlot } from './type-check-slot.js';
import { runSimKit } from './run.js';

test('books, refuses, releases after failure and fails closed on a broken book', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'type-check-slot-'));
  try {
    const policy = { ...loadTscRadiusPolicy().slots, dir, pollSec: 0.01 };
    const ports = fileSlotPorts(policy, () => {}, true);
    ports.memory = () => ({ totalGb: 64, availableGb: 64 });
    ports.cores = () => 16;
    const opts = { owner: 'first', waitMs: 0, policy, ports };
    const ledger = join(dir, 'ledger.json');
    const result = await withTypeCheckSlot(async () => {
      expect(JSON.parse(readFileSync(ledger, 'utf8')).length).toBe(1);
      return withTypeCheckSlot(async () => { throw new Error('must not run'); }, { ...opts, waitMs: 20 });
    }, opts);
    expect(result.status).toBe('measured');
    if (result.status !== 'measured') throw new Error('missing result');
    expect(result.value.status).toBe('not-measured');
    if (result.value.status !== 'not-measured') throw new Error('unexpected admission');
    expect(result.value.reason).toBe('not measured: no room for a type check');
    const requestedWaitMs = 20;
    expect(result.value.waitedMs >= requestedWaitMs).toBe(true);
    expect(JSON.parse(readFileSync(ledger, 'utf8'))).toEqual([]);
    await expect(withTypeCheckSlot(async () => { throw new Error('stopped'); }, opts)).rejects.toThrow('stopped');
    const next = await withTypeCheckSlot(async () => 'next', opts);
    expect(next.status).toBe('measured');
    if (next.status !== 'measured') throw new Error('next did not start');
    expect(next.value).toBe('next');
    writeFileSync(ledger, 'broken');
    await expect(withTypeCheckSlot(async () => 'unexpected', opts)).rejects.toThrow();
    await expect(withTypeCheckSlot(async () => 'unexpected', { ...opts, waitMs: NaN })).rejects.toThrow();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('runSimKit retains a refused slot detail in row and receipt without running the scene', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'simkit-slot-refusal-'));
  try {
    mkdirSync(join(dir, 'pack'));
    writeFileSync(join(dir, 'pack', 'sim-world-fixture.yaml'), 'schema: 1\nworld: fixture\nscenarios:\n  - id: REFUSED\n    module: src/ux-sim/sim-world/supervisors/goal-case-repair-2831b2cd-22190-1-proof.ts\n    typeCheck: true\n');
    const policy = { ...loadTscRadiusPolicy().slots, dir: join(dir, 'slots') };
    const ports = fileSlotPorts(policy, () => {}, true);
    ports.lock = () => false;
    let ran = false;
    const result = await runSimKit({ ref: 'fixture/REFUSED', packRoot: join(dir, 'pack'), parent: dir, seeds: [1], engine: 'legacy', isolate: 'inline',
      isolationDeps: { lockParent: dir, portFree: async () => true }, sourceHead: null,
      typeCheckSlot: { policy, ports, waitMs: 0 },
      runWorlds: async () => { ran = true; throw new Error('refused scene ran'); },
    });
    expect(ran).toBe(false);
    expect(result.receipt.verdict).toBe('not-measured');
    expect(result.receipt.runs[0]).toMatchObject({ status: 'not-measured', ok: false, firstDiff: 'not measured: no room for a type check: no-free-slot: ledger lock busy' });
    expect(result.receiptPath).not.toBeNull();
    const saved = JSON.parse(readFileSync(result.receiptPath!, 'utf8'));
    expect(saved.verdict).toBe('not-measured');
    expect(saved.runs[0].firstDiff).toBe('not measured: no room for a type check: no-free-slot: ledger lock busy');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
