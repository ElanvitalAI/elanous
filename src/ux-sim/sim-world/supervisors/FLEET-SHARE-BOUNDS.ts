// FLEET-SHARE-BOUNDS: on 12-23 at 05:16 the flow council gave cleanup 85% of the fleet and new work 5%, because the train had the longest
// queue. The shipped council tick reads a stage table of that shape and writes the share; the shipped fleet policy reads it back.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { runFlowNode } from '../../../kit/flow-council/node.js';
import { buildOverlapMap, loadOverlapPolicy } from '../../../kit/feature-overlap/index.js';
import { loadFleetConductorPolicy } from '../../../kit/fleet-conductor/graph-nodes.js';
import { setOpsValue } from '../../../kit/ops-values/door.js';
import { loadLivenessPolicy } from '../../../kit/pin-liveness/index.js';
import type { StageTable } from '../../../kit/stage-capacity/index.js';
import { writeTable } from '../../../kit/stage-capacity/live.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const row = (id: string, queue: number, queueNeed: number) => ({ id, label: id, owner: 'TC', lever: null, red: false, value: 10, target: 50, queue, queueNeed, room: 0, why: '', action: '', below: false });
const table = (at: number, train: number, impl: number) => ({ at: new Date(at).toISOString(), verdict: { front: 'train' }, organs: [], requests: [], rates: {}, aux: {},
  stages: [row('impl', impl, 20), row('review', 45, 40), row('pregate', 25, 40), row('train', train, 5), row('judge', 40, 20)] }) as unknown as StageTable;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FLEET-SHARE-BOUNDS',
  title: 'A long train queue never takes the fleet from new work: cleanup stays under its ceiling, new work and repairs above their floor, and both lines are ops values',
  async run({ universeRoot: root, recorder }) {
    mkdirSync(join(root, 'stage-capacity'), { recursive: true });
    const start = Date.now(), map = buildOverlapMap([], loadOverlapPolicy(), loadLivenessPolicy(), start, () => []);
    const tick = async (minute: number, train: number, impl: number) => {
      const now = start + minute * 60_000; // not-policy: unit conversion
      writeTable(root, table(now, train, impl));
      await runFlowNode({ input: { vars: { stateRoot: root } }, nodeInput: { operation: 'gather' }, outputs: {} }, now, { map, version: null, unmeasured: [] }, () => {});
      const s = loadFleetConductorPolicy(undefined, root).mix.stageShare;
      return s ? { work: Math.round((s.impl + s.repair) * 100), cleanup: Math.round(s.cleanup * 100), sum: Math.round(Object.values(s).reduce((a, b) => a + b, 0) * 100) } : null;
    };
    const night = await tick(0, 160, 20), calm = await tick(1, 0, 400);
    for (const [key, value] of [['work_share_min', 0.3], ['cleanup_share_max', 0.5]] as const)
      await setOpsValue({ key: `fleet-conductor.yaml#mix.${key}`, value, by: 'TC', why: 'scene: the lines move without a release', untilMs: start + 3_600_000 }, { stateRoot: root, now: new Date(start + 60_000) });
    const moved = await tick(2, 160, 20);
    const seen = { night, calmWorkOverFloor: (calm?.work ?? 0) > 60, moved };
    recorder.event('fleet.share', seen);
    const want = { night: { work: 60, cleanup: seen.night?.cleanup, sum: 100 }, calmWorkOverFloor: true, moved: { work: 30, cleanup: seen.moved?.cleanup, sum: 100 } };
    const inside = (night?.cleanup ?? 100) <= 10 && (night?.cleanup ?? 0) > 0 && (moved?.cleanup ?? 100) <= 50 && (moved?.cleanup ?? 0) > 10;
    return inside && JSON.stringify(seen) === JSON.stringify(want) ? { ok: true } : simWorldFailure(JSON.stringify({ seen, want, inside }), 'The queues alone decided the share');
  },
}];
