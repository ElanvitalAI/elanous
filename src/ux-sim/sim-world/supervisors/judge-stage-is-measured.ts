// JUDGE-STAGE-IS-MEASURED: a synthetic butler decision ledger feeds the installed stage table.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileMemory } from '../../../judge-butler/memory.js';
import { stageCapacityTick } from '../../../kit/stage-capacity/live.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'JUDGE-STAGE-IS-MEASURED',
  title: 'Judge signatures are measured from the case ledger',
  async run({ universeRoot: root, recorder }) {
    const now = Date.parse('2026-12-23T12:00:00.000Z');
    const memory = fileMemory(root);
    for (const [kind, at, subject] of [
      ['sign', '2026-12-23T11:45:00.000Z', 'CELL-1'],
      ['sign', '2026-12-23T11:50:00.000Z', 'CELL-2'],
      ['sign-refused', '2026-12-23T11:55:00.000Z', 'CELL-3'],
      ['sign', '2026-12-23T10:00:00.000Z', 'CELL-4'],
    ] as const) memory.appendCase({ kind, at, subject, why: 'synthetic decision', decidedBy: 'JUDGE-BUTLER', supervisedBy: 'JUD' });
    mkdirSync(join(root, 'loop-agents/judge-butler'), { recursive: true });
    writeFileSync(join(root, 'loop-agents/judge-butler/last-tick.json'), JSON.stringify({ at: '2026-12-23T12:00:00.000Z', queue: [{ cell: 'CELL-5', lane: 'evidence', since: '2026-12-23T11:30:00.000Z' }] }));
    stageCapacityTick(root, now, 50, { idleWithWork: null, pregateWaiting: null, pregateRoom: null, landsPerHour: null });
    const installed = JSON.parse(readFileSync(join(root, 'stage-capacity/latest.json'), 'utf8'));
    const judge = installed.stages.find((s: { id: string }) => s.id === 'judge');
    recorder.event('installed-judge', { judge });
    if (judge?.value !== 2) return simWorldFailure('judge signature count must be 2', `installed judge value: ${judge?.value}`);
    if (judge?.queue !== 1 || judge?.queueAgeMin !== 30) return simWorldFailure('judge queue and wait must be numeric', `installed queue ${judge?.queue}, wait ${judge?.queueAgeMin}`);
    return { ok: true };
  },
}];
