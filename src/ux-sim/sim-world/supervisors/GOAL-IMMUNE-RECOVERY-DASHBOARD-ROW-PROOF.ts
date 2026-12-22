import { strict as assert } from 'node:assert';
import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { closeFailure, submitFailure } from '../../../kit/failure-inbox/index.js';
import { buildDashboard, dashboardLines, DEFAULT_PROBES } from '../../../ops-dashboard/operating-dashboard.js';
import type { SimWorldScenario } from '../types.js';

const id = 'GOAL-IMMUNE-RECOVERY-DASHBOARD-ROW-PROOF';
const minute = 60_000;

async function dashboard(root: string, now: number) {
  const unexpected = async (): Promise<string> => { throw Error('Unexpected external command'); };
  const snapshot = await buildDashboard({
    ctx: { stateRoot: root, hqRoot: root, now: new Date(now), version: 'test', run: unexpected, eln: unexpected },
    probes: DEFAULT_PROBES.filter(p => p.axis === 'RECOVERY'),
    previous: null, ledgerLines: [],
  });
  const lines = dashboardLines(snapshot).join('\n').split('\n');
  assert.equal(lines.length, 3); // header, one recovery line, decisions
  assert.ok(lines[1]?.startsWith('RECOVERY: '));
  return { line: lines[1], metrics: snapshot.metrics };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id, title: 'Recovery shows pending work and proven closures together',
    async run({ universeRoot: root }) {
      const now = Date.now();
      await submitFailure('Pending incident', {}, root, now - 12 * minute);
      const fixed = await submitFailure('Resolved incident', {}, root, now - 9 * minute);
      await closeFailure(fixed.id, 'test green fixture', root, now - 2 * minute);
      const { line, metrics } = await dashboard(root, now);
      assert.match(line, /^RECOVERY: failures · open 1 · oldest 12m · closed\/h 1 · failure_close_p50_min · 7 · target /);
      assert.deepEqual(metrics, { recoveryOpen: 1, recoveryOldestMin: 12, recoveryClosed1h: 1 });
      return { ok: true };
    },
  },
  {
    id: id + '-REPEAT', title: 'Repeated reports keep the oldest age and no closure sample',
    async run({ universeRoot: root }) {
      const now = Date.now();
      for (const age of [75, 1]) await submitFailure('Repeated incident', {}, root, now - age * minute);
      const { line } = await dashboard(root, now);
      assert.match(line, /open 1 · oldest 75m · closed\/h 0 · failure_close_p50_min · unmeasured /);
      return { ok: true };
    },
  },
  {
    id: id + '-TORN', title: 'A torn inbox revision cannot report zero work or expose evidence',
    async run({ universeRoot: root }) {
      await submitFailure('Pending incident', {}, root);
      appendFileSync(join(root, 'failure-inbox.jsonl'), '{"evidence":"private');
      assert.deepEqual(await dashboard(root, Date.now()), {
        line: 'RECOVERY: unmeasured(cannot read recovery metrics)', metrics: {},
      });
      return { ok: true };
    },
  },
];
