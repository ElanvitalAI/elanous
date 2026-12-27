import { expect, test } from 'bun:test';
import { loadFleetBatchPolicy, runFleetBatch, type RunFleetBatchInput } from './fleet-batch.js';

const run = (spotHarvest: NonNullable<RunFleetBatchInput['spotHarvest']>) => runFleetBatch({
  goals: [{ id: 'one', goal: 'Implement the cell' }],
  kind: 'child-harness',
  host: { hostname: 'spot-test', totalRamMb: 65536, freeRamMb: 60000, cpus: 16, load1: 0 },
  hqHost: 'hq-box', hqIdentity: 'other', byHost: {}, policy: loadFleetBatchPolicy(),
  spotHost: () => true, spotHarvest,
  fleet: {
    async spawn() { throw new Error('direct spawn must not run on a spot'); },
    async collect() { throw new Error('nothing was spawned'); },
    async stop() { return { ok: true as const, detail: 'nothing live' }; },
  },
});

test('spot placement waits for an asynchronous harvest door and preserves refusal', async () => {
  let answer!: (value: { ok: false; refused: string }) => void;
  let entered!: () => void;
  const called = new Promise<void>(resolve => { entered = resolve; });
  let settled = false;
  const result = run(() => new Promise(resolve => { answer = resolve; entered(); })).then(value => { settled = true; return value; });
  await called;
  await Bun.sleep(0);
  expect(settled).toBe(false);
  answer({ ok: false, refused: 'launch failed' });
  const refused = await result;
  expect(refused.envelopes[0]?.state).toBe('refused');
  expect(refused.envelopes[0]?.summary).toContain('SPOT-DIRECT-BATCH-NO-HARVEST');
  expect(refused.envelopes[0]?.summary).toContain('launch failed');

  const placed = await run(async () => ({ ok: true, line: 'mission started' }));
  expect(placed.envelopes[0]?.state).toBe('placed');
  expect(placed.envelopes[0]?.summary).toContain('mission started');
});
