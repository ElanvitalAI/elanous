import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { triageCountOnce, triageRunOnce, triageCellsFrom } from '../../../cli/land-graph-cli.js';
import { livePrTriagePolicy, prAgingPolicyPath } from '../../../kit/pr-aging/index.js';
import { parseFleetFacts, parseFleetTriagePolicy } from '../../../kit/pr-aging/fleet-triage.js';
import type { PrInfo } from '../../../land-graph/land-graph.js';
import { loadDirectiveLedger, sweepDirectives } from '../../elan-sim/sweep/directives.js';
import { loadSweepPolicy } from '../../elan-sim/sweep/policy.js';
import { recordSweep } from '../../elan-sim/sweep/sweep.js';
import { ledgerPaths, readRows } from '../../elan-sim/sweep/findings.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DIRECTIVE-BREACH-OP-5F72FD7C',
  title: 'OP directive 5096 inactive PR recovery',
  async run(ctx) {
    const root = ctx.universeRoot;
    const policy = livePrTriagePolicy();
    if (!policy) return simWorldFailure('triage policy unreadable');
    const fleet = parseFleetTriagePolicy(readFileSync(prAgingPolicyPath(), 'utf8'));
    const now = new Date('2026-12-19T06:00:00Z');
    const old = new Date('2026-11-19T06:00:00Z');
    // 86 is the original observation in directive 5096's board cell.
    const prs: PrInfo[] = Array.from({ length: 86 }, (_, i) => {
      const number = i + 1;
      return { number, head: String(number).padStart(40, '0'), base: 'main', state: 'OPEN', draft: false,
        title: `Change ${number}`, body: '', files: [`src/change-${number}.ts`], headRef: `${fleet.agentBranchPrefixes[0]}change-${number}`,
        author: fleet.agentAuthors[0]!, labels: [], createdAt: old.toISOString() };
    });
    const board = prs.map(p => ({ id: `CELL-${p.number}`, title: 'Finished', status: 'green' as const,
      evidence: `PR #${p.number}`, updatedAt: old.toISOString(), updatedBy: 'fixture' }));
    const cells = triageCellsFrom(board);
    const deps = { stateRoot: root, now: () => now, listPrs: async () => [...prs],
      headTimes: () => new Map(prs.map(p => [p.head, old.getTime()])) };
    const src = { seatRoot: root, cellOf: cells, reviewMust: () => null, reviewFail: () => false };
    const before = await triageCountOnce(deps, policy, src);
    if (before.kpi.inactive_prs !== 86) return simWorldFailure(`expected original 86 inactive PRs, got ${before.kpi.inactive_prs}`);
    const rows = loadDirectiveLedger().filter(row => row.id === '5096');
    if (rows.length !== 1) return simWorldFailure('directive 5096 missing or duplicated');
    const initialPatrol = sweepDirectives(loadSweepPolicy(), { stateRoot: root, rows });
    const original = initialPatrol.findings.filter(row => row.elan === 'OP' && row.shape === 'directive-breach' && row.subject === '5096');
    if (initialPatrol.status !== 'ok' || original.length !== 1 || !original[0]!.evidence.includes('= 86 >'))
      return simWorldFailure('expected the original OP directive 5096 breach at 86');
    ctx.recorder.event('directive:5096:before', { inactive: before.kpi.inactive_prs, breaches: original.length });
    const home = join(root, 'land-graph');
    mkdirSync(home, { recursive: true });
    const queue = join(home, 'hq-lane.queue');
    for (const suffix of ['', '.lk', '.lock']) writeFileSync(queue + suffix, '');
    const facts = parseFleetFacts(prs.map(p => ['F', p.number, p.head, '0'.repeat(40), 1, p.head, 0, 1, 0].join('\t')).join('\n'));
    let result: { kpi: typeof before.kpi } = before;
    // Each successful run must remove at least one PR, bounding retries by the original backlog.
    while (prs.length > 0) {
      const previous = prs.length;
      result = await triageRunOnce(deps, policy, now, { force: true, enabled: true, started: Date.now() },
        () => ({ ready: () => ({ ok: true }), alive: () => false, incidents: rows => ({ opened: [], open: rows.length }),
          notifySuperseded: () => ({ ok: true }), close: number => {
            const index = prs.findIndex(pr => pr.number === number);
            if (index < 0) return { ok: false, reason: 'PR is not open' };
            prs.splice(index, 1);
            return { ok: true };
          } }),
        { queue, facts, board, decide: () => ({ choice: 'close', rationale: 'Already present on main', confidence: 1 }) }, src);
      if (prs.length >= previous) break;
    }
    const written = JSON.parse(readFileSync(join(home, 'pr-triage.json'), 'utf8'));
    const patrol = sweepDirectives(loadSweepPolicy(), { stateRoot: root, rows });
    if (patrol.status !== 'ok') return simWorldFailure(`directive patrol not measured: ${patrol.why}`);
    const recorded = recordSweep([patrol], loadSweepPolicy(), { stateRoot: root, now, map: null, ports: { board: null, mail: null } });
    const breaches = recorded.rows.filter(row => row.key === 'OP|directive-breach|5096');
    const path = ledgerPaths(root, loadSweepPolicy()).findings;
    const count = () => readRows(path).filter(row => row.key === 'OP|directive-breach|5096').length;
    const afterFirst = count();
    recordSweep([patrol], loadSweepPolicy(), { stateRoot: root, now, map: null, ports: { board: null, mail: null } });
    const afterSecond = count();
    if (afterFirst !== 0 || afterSecond !== 0) return simWorldFailure(`expected zero OP breach ledger rows and no new rows, got ${afterFirst} and ${afterSecond}`);
    ctx.recorder.event('directive:5096', { inactive: written.kpi.inactive_prs, returned: result.kpi.inactive_prs, breaches: breaches.length });
    if (written.kpi.inactive_prs !== 0 || result.kpi.inactive_prs !== 0 || breaches.length !== 0)
      return simWorldFailure(`expected inactive_prs 0 and no OP|directive-breach|5096 rows; got ${written.kpi.inactive_prs} and ${breaches.length}`, 'inactive-pr-directive-breach');
    return { ok: true };
  },
}];
