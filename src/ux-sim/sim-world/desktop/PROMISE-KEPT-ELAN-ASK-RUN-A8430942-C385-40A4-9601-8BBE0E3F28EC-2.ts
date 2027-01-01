import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { runBothHands, type BothHandsPart } from '../../../rtcu/multi-os/both-hands.js';
import { simWorldScenarios as original } from './winmac-side-stop-outcomes.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PROMISE-KEPT-ELAN-ASK-RUN-A8430942-C385-40A4-9601-8BBE0E3F28EC-2',
  title: 'Side stop preserves completed and independent outcomes',
  async run(ctx) {
    const stop = new AbortController();
    const completed = Buffer.from('completed Windows file');
    const missing = Buffer.from('unavailable Windows file');
    const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
    const plan: BothHandsPart[] = [
      { id: 'completed', hand: 'windows' },
      { id: 'unavailable', hand: 'windows' },
      { id: 'later', hand: 'windows' },
      { id: 'independent', hand: 'mac' },
      { id: 'uses-completed', hand: 'mac', dependsOn: { id: 'completed', sha256: digest(completed) } },
      { id: 'uses-unavailable', hand: 'mac', dependsOn: { id: 'unavailable', sha256: digest(missing) } },
    ];
    const calls: string[] = [];
    let received: string | undefined;
    const rows = await runBothHands(plan, {
      signal: new AbortController().signal, handSignals: { windows: stop.signal }, now: () => 1,
      windows: async part => {
        calls.push(part.id);
        if (part.id === 'unavailable') { stop.abort(); return missing; }
        return completed;
      },
      mac: async (part, input) => {
        calls.push(part.id);
        if (part.id === 'uses-completed') received = input?.toString();
        return Buffer.from(part.id);
      },
    });
    const statuses = rows.map(row => row.status);
    assert.deepEqual(statuses, ['done', 'stopped', 'stopped', 'done', 'done', 'blocked'], `Expected completed, stopped, stopped, independent done, completed-file done, unavailable blocked; observed ${JSON.stringify(statuses)}`);
    assert.deepEqual(calls.sort(), ['completed', 'independent', 'unavailable', 'uses-completed'], `Expected no later Windows or unavailable dependent calls; observed ${JSON.stringify(calls)}`);
    assert.equal(received, completed.toString(), `Expected completed file bytes; observed ${JSON.stringify(received)}`);
    assert.equal(rows[5]!.why, 'Expected result from unavailable; observed no successful result', `Expected unavailable dependency explanation; observed ${rows[5]!.why}`);
    assert.equal(rows[2]!.startedAt, null, `Expected later Windows step not started; observed ${rows[2]!.startedAt}`);
    const prior = await original[0]!.run(ctx);
    if (!prior.ok) return prior;
    ctx.recorder.event('desktop.promise-kept-side-stop', { statuses, calls });
    return { ok: true };
  },
}];
