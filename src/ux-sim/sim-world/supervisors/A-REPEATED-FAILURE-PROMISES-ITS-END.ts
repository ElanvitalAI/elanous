import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { failures, promoteRepeatFailures, recordFailure } from '../../../kit/failure-inbox/index.js';
import { opsNumber } from '../../../kit/ops-values/reader.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

/** The scene enters the real failure inbox and invokes the real repeat promoter; only its outside observations are synthetic. */
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'A-REPEATED-FAILURE-PROMISES-ITS-END',
  title: 'Repeated failures get measurable promises, while waits and state-only observations stay in the inbox',
  async run() {
    const root = mkdtempSync(join(tmpdir(), 'repeat-promise-scene-'));
    try {
      const min = opsNumber('failure-inbox.yaml#repeat_structural_min', root);
      const repeat = (line: string, report: Parameters<typeof recordFailure>[1]) => {
        for (let i = 0; i < min; i++) recordFailure(line, report, root, i + 1);
      };
      repeat('src/scene.test.ts > suite > repeated test', { kind: 'test', ref: 'src/scene.test.ts > suite > repeated test', by: 'scene' });
      repeat('src/scene.test.ts > suite > another repeated test', { kind: 'test', ref: 'src/scene.test.ts > suite > another repeated test', by: 'scene' });
      repeat('probe failure', { kind: 'loop', ref: 'probe', by: 'scene', command: 'eln probe read', answer: 'healthy' });
      repeat('KPI 60 below target 80', { kind: 'loop', ref: 'kpi', by: 'scene', command: 'eln kpi read', actual: 60, target: 80 });
      for (const line of ['Fleet seats are free while goals wait: host-unfit', 'Body hand-tab: stalled', 'Host environment suspected'])
        repeat(line, { kind: 'loop', ref: 'wait', by: 'scene' });
      const cells: any[] = [];
      promoteRepeatFailures(root, 100, (_version, cell) => cells.push(cell));
      const rows = failures(root);
      const promises = cells.map(cell => cell.doneCriterion as string);
      const noCells = rows.filter(row => ['Fleet seats are free while goals wait: host-unfit', 'Body hand-tab: stalled', 'Host environment suspected'].includes(row.line));
      const oneTest = cells.filter(cell => String(cell.doneCriterion).includes('src/scene.test.ts')).length === 1;
      if (cells.length !== 3 || !oneTest || promises.some(p => p.startsWith('Remove the cause')) || noCells.some(row => row.structCell || row.count !== min))
        return simWorldFailure(JSON.stringify({ cells: promises, waits: noCells.map(row => ({ line: row.line, count: row.count, decision: row.decision })) }));
      if (!promises.some(p => p.includes('eln probe read') && p.includes('healthy')) || !promises.some(p => p.includes('60') && p.includes('80') && p.includes('eln kpi read')))
        return simWorldFailure(JSON.stringify({ cells: promises }));
      return { ok: true };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
