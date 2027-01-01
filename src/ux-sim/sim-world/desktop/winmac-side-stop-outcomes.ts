import assert from 'node:assert/strict';
import { runBothHands, type BothHandsPart } from '../../../rtcu/multi-os/both-hands.js';
import type { SimWorldScenario } from '../types.js';

export async function verifySideStopOutcomes(): Promise<void> {
  const stop = new AbortController();
  const calls: string[] = [];
  const plan: BothHandsPart[] = [
    { id: 'finished', hand: 'windows' },
    { id: 'file', hand: 'windows' },
    { id: 'later', hand: 'windows' },
    { id: 'independent', hand: 'mac' },
    { id: 'dependent', hand: 'mac', dependsOn: { id: 'file', sha256: '0'.repeat(64) } },
  ];
  const rows = await runBothHands(plan, {
    signal: new AbortController().signal, handSignals: { windows: stop.signal }, now: () => 1,
    windows: async part => { calls.push(part.id); if (part.id === 'file') stop.abort(); return Buffer.from(part.id); },
    mac: async part => { calls.push(part.id); return Buffer.from(part.id); },
  });
  assert.deepEqual(rows.map(row => row.status), ['done', 'stopped', 'stopped', 'done', 'blocked']);
  assert.deepEqual(calls.sort(), ['file', 'finished', 'independent']);
  assert.equal(rows[4]!.why, 'Expected result from file; observed no successful result');
  assert.equal(rows[0]!.why, 'Completed');
  assert.equal(rows[2]!.startedAt, null);

  const late = new AbortController();
  const after = await runBothHands([
    { id: 'win', hand: 'windows' },
    { id: 'mac', hand: 'mac', dependsOn: { id: 'win', sha256: '2d711642b726b04401627ca9fbac32f5c8530fb1903cc4db02258717921a4881' } },
  ], {
    signal: new AbortController().signal, handSignals: { windows: late.signal }, now: () => 1,
    windows: async () => Buffer.from('x'),
    mac: async (_part, input) => { late.abort(); assert.equal(input?.toString(), 'x'); return Buffer.from('mac'); },
  });
  assert.deepEqual(after.map(row => row.status), ['done', 'done']);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WINMAC-SIDE-STOP-OUTCOMES',
  title: 'Side stop preserves independent and completed outcomes',
  async run(ctx) {
    await verifySideStopOutcomes();
    ctx.recorder.event('desktop.side-stop-outcomes', { verified: true });
    return { ok: true };
  },
}];
