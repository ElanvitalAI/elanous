import assert from 'node:assert/strict';
import { runBothHands } from '../../../rtcu/multi-os/both-hands.js';
import type { SimWorldScenario } from '../types.js';
import { simWorldScenarios as parentScenarios } from './WINMAC-BOTH-HANDS-AT-ONCE.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WINMAC-BOTH-HANDS-AT-ONCE-REST-C1',
  title: 'Independent Windows and Mac parts both start before either ends',
  async run(ctx) {
    const parent = await parentScenarios[0]!.run(ctx);
    assert(parent.ok, `Expected the existing scenario to pass; observed ${JSON.stringify(parent)}`);
    let clock = 0;
    const starts: string[] = [];
    let release!: () => void;
    const bothStarted = new Promise<void>(resolve => { release = resolve; });
    const hand = async (part: { id: string }) => {
      starts.push(part.id);
      if (starts.length === 2) release();
      await bothStarted;
      return Buffer.from(part.id);
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const rows = await Promise.race([
        runBothHands([{ id: 'windows', hand: 'windows' }, { id: 'mac', hand: 'mac' }], {
          windows: hand, mac: hand, now: () => ++clock, signal: new AbortController().signal,
        }),
        new Promise<never>((_, reject) => {
          // wait-reason: detect a serial scheduler without leaving the simulation waiting forever.
          timer = setTimeout(() => reject(Error(`Expected both independent parts to start; observed ${JSON.stringify(starts)}`)), 2000);
        }),
      ]);
      assert.equal(rows.length, 2, `Expected two result rows; observed ${JSON.stringify(rows)}`);
      assert.deepEqual(rows.map(row => [row.id, row.status]), [['windows', 'done'], ['mac', 'done']], `Expected both result rows done; observed ${JSON.stringify(rows)}`);
      assert(rows[0]!.startedAt !== null && rows[1]!.startedAt !== null && rows[0]!.endedAt !== null && rows[1]!.endedAt !== null && rows[1]!.startedAt < rows[0]!.endedAt && rows[0]!.startedAt < rows[1]!.endedAt, `Expected overlapping independent parts; observed ${JSON.stringify(rows)}`);
      ctx.recorder.event('desktop.both-hands.rest-c1', { seed: ctx.seed, rows });
      return { ok: true };
    } finally {
      if (timer) clearTimeout(timer);
      release();
    }
  },
}];
