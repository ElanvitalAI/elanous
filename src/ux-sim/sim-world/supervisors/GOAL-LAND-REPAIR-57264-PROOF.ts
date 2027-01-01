import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { simWorldScenarios as queueScenes } from '../land/land-queue-open-only.js';
import { simWorldScenarios as movedScenes } from '../land/together-main-moved.js';
import { simWorldScenarios as pairScenes } from '../land/together-blocks-pair.js';
import { ledgerWaits } from '../../../land-graph/train/ended-prs.js';
import { parseQueue } from '../../../land-graph/train/queue.js';
import { waitingFor } from '../../../kit/council-knowledge/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-57264-PROOF',
  title: 'The queue sweep retains both open-queue and waiting-count checks',
  async run(ctx) {
    try {
      for (let i = 0; i < 2; i++) {
        const result = await queueScenes[0]!.run(ctx);
        if (!result.ok) return result;
        const train = join(ctx.universeRoot, `${ctx.engine}-queue-open-only`, 'land-graph');
        const queue = parseQueue(readFileSync(join(train, 'train/hq-lane.queue'), 'utf8')).map(row => row.pr);
        const waits = [...ledgerWaits(join(train, 'train.jsonl'))().keys()].sort((a, b) => a - b);
        const mainQueue = parseQueue(readFileSync(join(ctx.universeRoot, 'lane.queue'), 'utf8')).map(row => row.pr);
        const events = readFileSync(join(ctx.universeRoot, 'train.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
        const waiting = waitingFor(events, '2026-12-25T00:02:00Z', 1, x => x);
        if (JSON.stringify(queue) !== '[10,20]' || JSON.stringify(waits) !== '[10,20]' ||
            JSON.stringify(mainQueue) !== '[3]' || JSON.stringify(waiting) !== '{"check":1}') {
          return simWorldFailure('The queue or waiting counts lost a side of the repair');
        }
      }
      const pair = await pairScenes[0]!.run(ctx);
      if (!pair.ok) return pair;
      const moved = await movedScenes[0]!.run(ctx);
      if (!moved.ok) return moved;
      return { ok: true };
    } catch (error) {
      return simWorldFailure(String(error));
    }
  },
}];
