// JUDGE-SELF-BREACH-ALIAS follow-up: the merged lead (REVIEW-LOOP) has no liaison primary_kpi — the judge butler's lever-table KPI
// (greens_per_hour, listed in the lead's kpis) is read instead of «unmeasured · act 0» every tick.
import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { liveFlowRead } from './self-breach-act.js';
import { situationDir } from '../liaison/live.js';
import { SITUATION_FILE } from '../liaison/index.js';

test('JUDGE-BUTLER flow = greens_per_hour from the situation snapshot although REVIEW-LOOP has no primary_kpi', () => {
  const root = mkdtempSync(join(tmpdir(), 'judge-flow-'));
  try {
    const dir = situationDir(root); mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, SITUATION_FILE), JSON.stringify({ at: '2026-12-21T11:00:00.000Z', greensPerH: 0, landsPerH: 12 }));
    const now = new Date('2026-12-21T11:00:00.000Z');
    expect(liveFlowRead('judge-butler', 'JUDGE-BUTLER', root, now)).toBeNull(); // the old read: no primary KPI → unmeasured
    const f = liveFlowRead('judge-butler', 'JUDGE-BUTLER', root, now, 'greens_per_hour');
    expect(f?.kpi).toBe('greens_per_hour');
    expect(f?.value).toBe(0);
    expect(f?.dir).toBe('at_least');
    expect(liveFlowRead('judge-butler', 'JUDGE-BUTLER', root, now, 'not_a_kpi_of_the_lead')).toBeNull();
  } finally { rmSync(root, { recursive: true, force: true }); }
});
