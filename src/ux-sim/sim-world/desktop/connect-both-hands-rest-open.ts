import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { runBothHands, type BothHandsPart } from '../../../rtcu/multi-os/both-hands.js';
import { simWorldScenarios as parent } from './WINMAC-BOTH-HANDS-AT-ONCE.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CONNECT-BOTH-HANDS-REST-OPEN',
  title: 'Independent Windows and Mac parts finish despite failure',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'connect-both-hands');
    await mkdir(root, { recursive: true });
    const parts: BothHandsPart[] = [{ id: 'win', hand: 'windows' }, { id: 'mac', hand: 'mac' }];
    for (const failed of [undefined, 'windows', 'mac'] as const) {
      let clock = 0;
      const events: string[] = [];
      const hand = async (part: BothHandsPart) => {
        events.push(`start:${part.hand}`);
        // Yield to the event loop so a serial scheduler finishes without hanging and fails the overlap check.
        await new Promise<void>(resolve => setImmediate(resolve));
        if (part.hand === failed) {
          events.push(`fail:${part.hand}`);
          throw Error('device failed');
        }
        await writeFile(join(root, `${failed ?? 'success'}-${part.hand}`), part.id);
        events.push(`end:${part.hand}`);
        return Buffer.from(part.id);
      };
      const rows = await runBothHands(parts, {
        windows: hand, mac: hand, now: () => ++clock, signal: new AbortController().signal,
      });
      if (!failed) {
        assert.deepEqual(events.slice(0, 2), ['start:windows', 'start:mac']);
        assert.deepEqual(rows.map(row => [row.id, row.hand, row.status, row.why]), [
          ['win', 'windows', 'done', 'Completed'], ['mac', 'mac', 'done', 'Completed'],
        ]);
        assert(rows[0]!.startedAt !== null && rows[0]!.endedAt !== null && rows[1]!.startedAt !== null && rows[1]!.endedAt !== null);
        assert(rows[1]!.startedAt! < rows[0]!.endedAt! && rows[0]!.startedAt! < rows[1]!.endedAt!);
      } else {
        assert.deepEqual(rows.map(row => [row.id, row.hand, row.status, row.why]), failed === 'windows'
          ? [['win', 'windows', 'failed', 'Expected a completed part; observed device failed'], ['mac', 'mac', 'done', 'Completed']]
          : [['win', 'windows', 'done', 'Completed'], ['mac', 'mac', 'failed', 'Expected a completed part; observed device failed']]);
        assert(rows.every(row => row.startedAt !== null && row.endedAt !== null));
      }
      ctx.recorder.event('desktop.connect-both-hands', { failed: failed ?? null, events, rows });
    }
    // Preserve the existing linked-work, digest, failure and stop checks as well.
    assert((await parent[0]!.run(ctx)).ok);
    return { ok: true };
  },
}];
