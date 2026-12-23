// HANDS-UNREAD-IS-NOT-ZERO: on 12-23 07:28 DSP's scan was old, the stage table fell back to the pane snapshot, which saw no pane, and wrote
// «0 of 0 hands work» as a healthy stage. 14 hands worked.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { agentHome } from '../../../loop-agent/memory.js';
import { stageCapacityTick } from '../../../kit/stage-capacity/live.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HANDS-UNREAD-IS-NOT-ZERO',
  title: 'Hands whose panes were not seen are named and never count as zero; when most were not seen, the stage is neither healthy nor red',
  async run({ universeRoot: root, recorder }) {
    const now = Date.parse('2026-12-22T22:28:00Z'), at = (min: number) => new Date(now - min * 60_000).toISOString();
    const snaps = join(root, 'fed-state/snapshots'), dsp = agentHome(root, 'dsp');
    for (const dir of [snaps, dsp]) mkdirSync(dir, { recursive: true });
    writeFileSync(join(snaps, 'situation.json'), JSON.stringify({ at: at(2), readyCells: 2057 }));
    const hands = (snapshot: object, scanAge: number) => {
      writeFileSync(join(snaps, 'latest.json'), JSON.stringify({ at: at(2), totals: { hands: snapshot } }));
      writeFileSync(join(dsp, 'working-hands.json'), JSON.stringify({ at: at(scanAge), rosterReady: 2057, facet: { working: 14, idle: 0, stalled: 12, ready: 2057 } }));
      const row = stageCapacityTick(root, now, 50, { idleWithWork: 0, pregateWaiting: 0, pregateRoom: 1, landsPerHour: null }).stages.find(s => s.id === 'hands')!;
      return [row.value, row.red, row.why.match(/본 손 .*?못 본 손 \d+/u)?.[0] ?? null];
    };
    const seen = { none: hands({ working: 0, idle: 0, holding: 0, noPane: 31 }, 600), most: hands({ working: 14, idle: 0, holding: 0, noPane: 17 }, 600),
      half: hands({ working: 14, idle: 2, holding: 1, noPane: 17 }, 600), scan: hands({ working: 0, idle: 0, holding: 0, noPane: 31 }, 2),
      noCount: hands({ working: 0, idle: 0, holding: 0 }, 600), badCount: hands({ working: 0, idle: 0, holding: 0, noPane: -1 }, 600), noWorking: hands({ idle: 1, holding: 0, noPane: 0 }, 600), noIdle: hands({ working: 9, holding: 0, noPane: 0 }, 600) };
    recorder.event('hands.read', seen);
    const want = { none: [null, null, '본 손 0(일하는 중 0), 못 본 손 31'], most: [null, null, '본 손 14(일하는 중 14), 못 본 손 17'],
      half: [14, true, '본 손 17(일하는 중 14), 못 본 손 17'], scan: [14, true, null],
      noCount: [null, null, null], badCount: [null, null, null], noWorking: [null, null, null], noIdle: [null, null, null] };
    return JSON.stringify(seen) === JSON.stringify(want) ? { ok: true } : { ok: false, reason: 'Hands that were not read count as zero', diff: JSON.stringify({ seen, want }) };
  },
}];
