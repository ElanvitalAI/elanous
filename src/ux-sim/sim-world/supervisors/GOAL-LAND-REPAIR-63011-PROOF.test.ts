import { expect, test } from 'bun:test';
import { simWorldScenarios } from './GOAL-LAND-REPAIR-63011-PROOF.js';

test('GOAL-LAND-REPAIR-63011-PROOF runs the reopened board through cancellation', async () => {
  const events: unknown[] = [];
  const result = await simWorldScenarios[0]!.run({ recorder: { event: (...args: unknown[]) => events.push(args) } } as never);
  expect(result).toEqual({ ok: true });
  expect(events).toEqual([['board.stop-reopened', { calls: ['one', 'two', 'one'] }]]);
});

test('concurrent reopened board cancellations retain independent records', async () => {
  const events: unknown[][] = [[], []];
  const results = await Promise.all(events.map(record => simWorldScenarios[0]!.run({ recorder: { event: (...args: unknown[]) => record.push(args) } } as never)));
  expect(results).toEqual([{ ok: true }, { ok: true }]);
  expect(events).toEqual([
    [['board.stop-reopened', { calls: ['one', 'two', 'one'] }]],
    [['board.stop-reopened', { calls: ['one', 'two', 'one'] }]],
  ]);
});

test('reopened board cancellation keeps independent records across processes', async () => {
  const script = `
    import { simWorldScenarios } from './src/ux-sim/sim-world/supervisors/GOAL-LAND-REPAIR-63011-PROOF.ts';
    const events = [];
    const result = await simWorldScenarios[0].run({ recorder: { event: (...args) => events.push(args) } });
    console.log(JSON.stringify({ result, events }));
  `;
  const children = Array.from({ length: 2 }, () => Bun.spawn([process.execPath, '-e', script], { stdout: 'pipe', stderr: 'pipe' }));
  const timeout = setTimeout(() => { for (const child of children) child.kill(); }, 10_000);
  try {
    const results = await Promise.all(children.map(async child => ({
      code: await child.exited,
      stdout: await new Response(child.stdout).text(),
      stderr: await new Response(child.stderr).text(),
    })));
    for (const result of results) {
      expect(result.code, result.stderr).toBe(0);
      expect(JSON.parse(result.stdout)).toEqual({ result: { ok: true }, events: [['board.stop-reopened', { calls: ['one', 'two', 'one'] }]] });
    }
  } finally { clearTimeout(timeout); }
}, 15_000);

test('reopened board cancellation produces the same record on consecutive runs', async () => {
  const runs: unknown[][] = [];
  for (let i = 0; i < 2; i++) {
    const events: unknown[] = [];
    const result = await simWorldScenarios[0]!.run({ recorder: { event: (...args: unknown[]) => events.push(args) } } as never);
    expect(result).toEqual({ ok: true });
    runs.push(events);
  }
  expect(runs).toEqual([
    [['board.stop-reopened', { calls: ['one', 'two', 'one'] }]],
    [['board.stop-reopened', { calls: ['one', 'two', 'one'] }]],
  ]);
});
