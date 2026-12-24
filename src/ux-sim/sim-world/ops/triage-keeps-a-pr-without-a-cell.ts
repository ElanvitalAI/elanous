import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { triageBoard, triageCellsFrom, triageRunOnce } from '../../../cli/land-graph-cli.js';
import { livePrTriagePolicy, prAgingPolicyPath } from '../../../kit/pr-aging/index.js';
import { parseFleetFacts, parseFleetTriagePolicy } from '../../../kit/pr-aging/fleet-triage.js';
import type { PrInfo } from '../../../land-graph/land-graph.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const NOW = Date.parse('2026-12-19T06:00:00Z');
const OLD = NOW - 240 * 3_600_000;
const sha = (n: number) => `c${String(n).padStart(5, '0')}`.padEnd(40, '0');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TRIAGE-KEEPS-A-PR-WITHOUT-A-CELL',
  title: 'Stale PRs require a green cell or landed evidence before closure',
  async run(ctx) {
    const policy = livePrTriagePolicy();
    if (!policy) return simWorldFailure('triage policy unreadable');
    const author = parseFleetTriagePolicy(readFileSync(prAgingPolicyPath(), 'utf8')).agentAuthors[0]!;
    const prs: PrInfo[] = [1, 2, 3, 4].map(number => ({ number, head: sha(number), base: 'main', state: 'OPEN', draft: true,
      title: `Change ${number}`, body: '', files: [`src/change-${number}.ts`], headRef: `fleet/change-${number}`,
      author, labels: [], createdAt: new Date(OLD).toISOString() }));
    const board = [
      { id: 'CELL-YELLOW', title: 'Yellow', status: 'yellow' as const, evidence: 'PR #2', updatedAt: new Date(OLD).toISOString(), updatedBy: 'fixture' },
      { id: 'CELL-GREEN', title: 'Green', status: 'green' as const, evidence: 'PR #4', updatedAt: new Date(OLD).toISOString(), updatedBy: 'fixture' },
    ];
    const readable = triageCellsFrom(board);
    const unreadableBoard = triageBoard(() => { throw new Error('board unavailable'); });
    const unknown = triageCellsFrom(unreadableBoard);
    const cells = prs.map(p => p.number === 3 ? unknown(p) : readable(p));
    if (unreadableBoard !== null || cells[0] !== null || cells[1]?.status !== 'yellow' || cells[2] !== undefined || cells[3]?.status !== 'green')
      return simWorldFailure(`fixture cells ${JSON.stringify(cells)} board ${JSON.stringify(unreadableBoard)}`);

    const root = ctx.universeRoot; const home = join(root, 'land-graph');
    mkdirSync(home, { recursive: true });
    const queue = join(home, 'hq-lane.queue');
    for (const suffix of ['', '.lk', '.lock']) writeFileSync(queue + suffix, '');
    const facts = parseFleetFacts(prs.map(p => ['F', p.number, p.head, sha(0), 1, p.head, 0, 0, 0].join('\t')).join('\n'));
    const closed: number[] = [];
    const run = await triageRunOnce({ stateRoot: root, listPrs: async () => prs, headTimes: () => new Map(prs.map(p => [p.head, OLD])) },
      policy, new Date(NOW), { force: true, enabled: true, started: Date.now() },
      () => ({ ready: () => ({ ok: true }), alive: () => false, incidents: rows => ({ opened: [], open: rows.length }),
        notifySuperseded: () => ({ ok: true }), close(n) { closed.push(n); return { ok: true }; } }),
      { queue, facts, board, decide: () => ({ choice: 'keep', rationale: 'fixture', confidence: 1 }) },
      { seatRoot: root, cellOf: p => p.number === 3 ? unknown(p) : readable(p), reviewMust: () => null, reviewFail: () => false });
    const written = JSON.parse(readFileSync(join(home, 'pr-triage.json'), 'utf8'));
    const decisions = written.rows.map((r: { pr: number; cls: string; state: string }) => [r.pr, r.cls, r.state]);
    const observed = { decisions, closed, open: written.inventory?.open_pr_inventory, staleDrafts: written.inventory?.staleDrafts,
      kpiOpen: written.kpi.open_prs, returnedStaleDrafts: run.inventory?.staleDrafts };
    ctx.recorder.event('triage:cell-closure', observed);
    if (JSON.stringify(observed) !== JSON.stringify({ decisions: [[1, 'keep', 'kept'], [2, 'keep', 'kept'], [3, 'keep', 'kept'], [4, 'stale-close', 'closed']], closed: [4], open: 3, staleDrafts: [1, 2, 3], kpiOpen: 3, returnedStaleDrafts: [1, 2, 3] }))
      return simWorldFailure(`closure and inventory ${JSON.stringify(observed)}`);
    return { ok: true };
  },
}];
