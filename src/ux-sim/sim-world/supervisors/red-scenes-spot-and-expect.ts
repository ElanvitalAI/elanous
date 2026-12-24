// RED-SCENES-SPOT-AND-EXPECT: exercise the original scenes, not substitutes for their checks.
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { simWorldScenarios as edge } from '../fleet/spot-edge-guardian.js';
import { simWorldScenarios as reclaim } from '../fleet/SPOT-RECLAIM-SIGNAL-MOVES-WORK-NOW.js';
import { simWorldScenarios as main } from '../ops/fu-main-356e3f7b0a8a3c19de7c.js';
import { simWorldScenarios as recovery } from './GOAL-FU-RECOVERY-67CD20316B0A2508C7EA-12-PROOF.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RED-SCENES-SPOT-AND-EXPECT',
  title: 'Spot and HQ scenes follow their product rules and expectation rows',
  async run(ctx) {
    const scenes = [edge.find(s => s.id === 'SPOT-EDGE-J')!, reclaim[0]!, main[0]!, recovery[0]!];
    for (const scene of scenes) {
      const result = await scene.run({ ...ctx, universeRoot: join(ctx.universeRoot, scene.id) });
      ctx.recorder.event('restored-scene', { id: scene.id, result });
      if (result.ok !== true) return simWorldFailure(`${scene.id} did not pass: ${JSON.stringify(result)}`);
    }
    const base = resolve(import.meta.dir, '../../worlds/expect');
    const rows = [
      ['fleet/fleet-no-push-foreign-pr.json', 'fleet/FLEET-NO-PUSH-FOREIGN-PR'],
      ['supervisors/MISSION-HARVEST-OPEN-PR-DEDUP.json', 'supervisors/MISSION-HARVEST-OPEN-PR-DEDUP'],
      ['fleet/spot-edge-guardian.json', 'fleet/SPOT-EDGE-L'],
    ];
    for (const [file, id] of rows) {
      const data = JSON.parse(readFileSync(join(base, file!), 'utf8'));
      const observed = data.entries[id!]?.expect;
      ctx.recorder.event('expect-row', { id, observed });
      if (observed !== 'green') return simWorldFailure(`${id}: expected green, observed ${JSON.stringify(observed)}`);
    }
    return { ok: true };
  },
}];
