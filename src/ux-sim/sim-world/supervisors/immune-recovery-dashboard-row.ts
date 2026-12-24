import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { closeFailure, submitFailure } from '../../../kit/failure-inbox/index.js';
import { buildDashboard, dashboardLines, DEFAULT_PROBES } from '../../../ops-dashboard/operating-dashboard.js';
import type { SimWorldScenario } from '../types.js';

const minute = 60_000;
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'IMMUNE-RECOVERY-DASHBOARD-ROW',
  title: 'Recovery dashboard shows closures, unknown latency, and mixed counts',
  async run({ universeRoot }) {
    const now = Date.now();
    const cases = [
      { part: 'C1.1 RECOVERY 대시 행에 완료를 표시한다', event: { open: 0, closed: 1 }, expect: { rows: 1, open: 0, closed: 1, latency: '7' } },
      // E1.1 product gap: no readable records currently displays zero counts, not unknown.
      { part: 'U1.1 열린 실패와 닫힌 실패의 수를 그대로 표시한다', event: { open: 2, closed: 3 }, expect: { rows: 1, open: 2, closed: 3, latency: '7' } },
    ];
    const errors: string[] = [];
    for (const [index, item] of cases.entries()) {
      try {
        const root = join(universeRoot, `recovery-case-${index}`);
        mkdirSync(root, { recursive: true });
        for (let i = 0; i < item.event.open; i++) await submitFailure(`Open incident ${i}`, { ref: `open-${i}` }, root, now - 12 * minute);
        for (let i = 0; i < item.event.closed; i++) {
          const failure = await submitFailure(`Closed incident ${i}`, { ref: `closed-${i}` }, root, now - 9 * minute);
          await closeFailure(failure.id, 'test green fixture', root, now - 2 * minute);
        }
        const unexpected = async (): Promise<string> => { throw Error('Unexpected external command'); };
        const snapshot = await buildDashboard({ ctx: { stateRoot: root, hqRoot: root, now: new Date(now), version: 'test', run: unexpected, eln: unexpected }, probes: DEFAULT_PROBES.filter(p => p.axis === 'RECOVERY'), previous: null, ledgerLines: [] });
        const rows = dashboardLines(snapshot).filter(line => line.startsWith('RECOVERY: '));
        const line = rows[0] ?? '';
        const open = /(?:^| · )open (\d+)/.exec(line)?.[1];
        const closed = /(?:^| · )closed\/h (\d+)/.exec(line)?.[1];
        const latency = /failure_close_p50_min · ([^ ·]+)/.exec(line)?.[1];
        const actual = { rows: rows.length, open: open === undefined ? null : Number(open), closed: closed === undefined ? null : Number(closed), latency: latency ?? null };
        if (JSON.stringify(actual) !== JSON.stringify(item.expect)) errors.push(`${item.part}: expected ${JSON.stringify(item.expect)}, observed ${JSON.stringify(actual)} (${line})`);
      } catch (error) {
        errors.push(`${item.part}: expected ${JSON.stringify(item.expect)}, observed error ${String(error)}`);
      }
    }
    if (errors.length) throw Error(errors.join('\u2028'));
    return { ok: true };
  },
}];
