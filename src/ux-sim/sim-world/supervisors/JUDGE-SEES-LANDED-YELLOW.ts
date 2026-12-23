import { strict as assert } from 'node:assert';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { butlerTarget } from '../../../judge-butler/live.js';
import { decideJudgeStage } from '../../../kit/judge-queue/stage-owner.js';
import { opsNumber } from '../../../kit/ops-values/reader.js';
import { setBoard } from '../../../release-loop/current-board.js';
import { writeSchedule } from '../../../release-loop/feature-store.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'JUDGE-SEES-LANDED-YELLOW',
  title: 'After the cut the judge follows the moved cells, and waiting cells always ask for bodies',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'judge-board'), hq = join(root, 'hq');
    const [now, next] = ['0.9.1', '0.9.2'];
    const target = () => { const t = butlerTarget({ hqRoot: hq, ledgerRoot: root }); return [t.version, t.actable]; };
    const file = (version: string, name: string, body: unknown) => {
      mkdirSync(join(root, 'release', version), { recursive: true });
      writeFileSync(join(root, 'release', version, name), JSON.stringify(body));
    };
    try {
      mkdirSync(hq, { recursive: true });
      setBoard({ to: now, by: 'SIM', cause: 'start', ledgerRoot: root });
      writeSchedule(now, { cutAt: '2026-01-01T00:00:00.000Z' }, 'SIM', root);
      assert.deepEqual(target(), [now, true], 'a passed cut time without a cut keeps the board');
      file(now, 'cut.json', { sha: 'a'.repeat(40) });
      assert.deepEqual(target(), [now, true], 'no later board is scheduled');
      writeSchedule(next, { cutAt: '2999-01-01T00:00:00.000Z' }, 'SIM', root);
      assert.deepEqual(target(), [next, true], 'the cut moved the cells to the next board');
      setBoard({ to: next, by: 'SIM', cause: 'published', ledgerRoot: root });
      assert.deepEqual(target(), [next, true], 'the flip at publish changes nothing');
      file(next, 'release.json', { version: next, publishedAt: '2026-01-02T00:00:00.000Z' });
      assert.deepEqual(target(), [next, false], 'a published board is never acted on');

      const per = opsNumber('judge-butler-shards.yaml#work_per_body'), max = opsNumber('judge-butler-shards.yaml#body_max');
      const bodies = (waitingCells: number) => decideJudgeStage({ waitingCells, evidenceBacklog: 0, cacheHitRatio: 1,
        availableBodies: max, busyBodies: 0, costLastHour: null }, new Date(0).toISOString()).bodyLimit;
      assert.deepEqual([0, 1, per * 3, per * max * 2].map(bodies), [0, 1, Math.min(3, max), max], 'bodies follow the waiting cells');
      ctx.recorder.event('judge-board', { now, next });
      return { ok: true };
    } catch (error) {
      return { ok: false, reason: 'judge board or bodies', diff: String(error) };
    }
  },
}];
