import { describe, expect, test } from 'bun:test';
import type { readHqLease } from '../hq/hq.js';
import { directLand } from './land-direct-cli.js';

type Lease = ReturnType<typeof readHqLease>;
const head = 'a'.repeat(40);
const input = { pr: '45224', head, reason: 'reviewed direct land' };
const valid = { record: { holder: 'minih', generation: 8, renewedAt: 100 }, expired: false, ageSeconds: 1 } as Lease;

/** Simulated lease owner, graph launch, and idempotent graph receipt across three seeds. */
describe('eln land direct lease routing', () => {
  for (const seed of [1, 2, 3]) {
    test(`seed ${seed}: holder uses the existing graph with one launch for a repeated PR/head`, () => {
      const started = new Set<string>();
      const invocations: { payload: Record<string, string>; key: string }[] = [];
      const deps = {
        lease: () => valid,
        host: () => 'minih',
        run: (payload: Record<string, string>, key: string) => {
          if (!started.has(key)) { invocations.push({ payload, key }); started.add(key); }
          return 0;
        },
      };
      expect(directLand(input, deps).ok).toBe(true);
      expect(directLand(input, deps).ok).toBe(true);
      expect(invocations).toHaveLength(1);
      expect(invocations[0]?.payload).toEqual({ pr: input.pr, head, reason: input.reason, extra: '', batch_receipt: '' });
      expect(invocations[0]?.key).toBe(`land-direct:45224:${head}`);
    });
  }
  test('a train batch receipt makes each boarding a new launch (a re-boarded car never replays the failed run)', () => {
    const keys: string[] = [];
    const deps = { lease: () => valid, host: () => 'minih', run: (_p: Record<string, string>, key: string) => { keys.push(key); return 0; } };
    directLand({ ...input, batchReceipt: '/s/land-graph/train-receipts/0123456789ab.json' }, deps);
    directLand({ ...input, batchReceipt: '/s/land-graph/train-receipts/ba9876543210.json' }, deps);
    expect(keys).toEqual([`land-direct:45224:${head}:0123456789ab`, `land-direct:45224:${head}:ba9876543210`]);
  });
  test('non-holder receives a one-line route without running the graph', () => {
    let calls = 0;
    const result = directLand(input, { lease: () => valid, host: () => 'mbp', run: () => { calls++; return 0; } });
    expect(result).toEqual({ ok: false, message: 'land direct: lease held by minih (generation 8); run this command on minih' });
    expect(calls).toBe(0);
  });
  test('expired or absent lease and invalid input fail closed', () => {
    let calls = 0;
    const run = () => { calls++; return 0; };
    for (const lease of [{ ...valid, expired: true }, { ...valid, record: null } as Lease]) {
      expect(directLand(input, { lease: () => lease, host: () => 'minih', run }).ok).toBe(false);
    }
    expect(directLand({ ...input, head: 'bad' }, { lease: () => valid, host: () => 'minih', run }).ok).toBe(false);
    expect(calls).toBe(0);
  });
  test('a failing gate is never reported as a landing', () => {
    expect(directLand(input, { lease: () => valid, host: () => 'minih', run: () => 8 }).ok).toBe(false);
  });
});
