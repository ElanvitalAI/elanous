import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { triageRunOnce } from '../../../cli/land-graph-cli.js';
import { livePrTriagePolicy, prAgingPolicyPath } from '../../../kit/pr-aging/index.js';
import { parseFleetFacts, parseFleetTriagePolicy } from '../../../kit/pr-aging/fleet-triage.js';
import type { PrInfo } from '../../../land-graph/land-graph.js';
import { lintAgentDir } from '../../../loop-agent/v3/agent-yaml.js';
import { readTriggerDecl } from '../../../loops/trigger-registry.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PR-LEAD-ELAN',
  title: 'Live PR-LEAD triage accounts for every open head',
  async run(ctx) {
    const repo = join(import.meta.dir, '../../../..');
    const trigger = readTriggerDecl('graphs/triggers/pr-triage.yaml', repo);
    const { compiled: agent, errors } = lintAgentDir(join(repo, 'graphs/loop-agents/pr-lead'));
    if (!agent) return simWorldFailure(`PR-LEAD compilation failed: ${errors.join(', ')}`);

    const policy = livePrTriagePolicy();
    if (!policy) return simWorldFailure('Missing triage policy');
    const stateRoot = ctx.universeRoot;
    const home = join(stateRoot, 'land-graph');
    mkdirSync(home, { recursive: true });
    const queue = join(home, 'hq-lane.queue');
    for (const suffix of ['', '.lk', '.lock']) writeFileSync(queue + suffix, '');

    // Two unrelated heads with no board cell or GREEN receipt. Only the first qualifies for closure.
    const author = parseFleetTriagePolicy(readFileSync(prAgingPolicyPath(), 'utf8')).agentAuthors[0]!;
    const prs: PrInfo[] = [16, 37].map(number => ({
      number, head: (number === 16 ? 'a' : 'b').repeat(40), base: 'main', state: 'OPEN', draft: number === 37,
      headRef: `fleet/change-${number}`, title: `Change ${number}`, body: '', author, labels: [],
      files: [`src/run-${number}.ts`], createdAt: number === 16 ? '2026-12-09T06:00:00Z' : '2026-12-16T18:00:00Z',
    }));
    const facts = parseFleetFacts(prs.map(p => ['F', p.number, p.head, 'c'.repeat(40), 1, p.head, 0, 0, 0].join('\t')).join('\n'));
    const closed: number[] = [];
    await triageRunOnce({
      stateRoot, listPrs: async () => prs, headTimes: () => new Map(prs.map(p => [p.head, Date.parse(p.createdAt!)])),
      receipt: () => null,
    }, policy, new Date('2026-12-19T06:00:00Z'), { force: true, enabled: true, started: Date.now() },
    () => ({
      ready: () => ({ ok: true }), alive: () => false, incidents: rows => ({ opened: [], open: rows.length }),
      notifySuperseded: () => ({ ok: true }), close(pr) { closed.push(pr); return { ok: true }; },
    }), { queue, facts, board: [], decide: () => ({ choice: 'keep', rationale: 'fixture', confidence: 1 }) },
    { seatRoot: stateRoot, cellOf: () => null, reviewMust: () => null, reviewFail: () => false });

    const ledger = JSON.parse(readFileSync(join(home, 'pr-triage.json'), 'utf8'));
    const rows = ledger.rows.map((r: { pr: number; head: string; state: string }) => [r.pr, r.head, r.state]);
    ctx.recorder.event('pr-lead.triage', { owner: trigger.owner, supervisor: trigger.supervisor, rows, closed });
    if (trigger.owner !== 'PR-LEAD' || trigger.supervisor !== 'pr-lead' || agent.levels.start !== 'live' ||
        agent.wake.registeredAs !== 'pr-triage' || agent.policies.inventory_limit !== 150 ||
        !agent.supervises?.some(s => s.graph === 'pr-triage' && s.kpis.includes('open_pr_inventory'))) {
      return simWorldFailure(`Expected live PR-LEAD triage with limit 150, got ${trigger.owner}/${trigger.supervisor}/${agent.levels.start}/${agent.policies.inventory_limit}`);
    }
    if (JSON.stringify(rows) !== JSON.stringify([[16, 'a'.repeat(40), 'closed'], [37, 'b'.repeat(40), 'kept']]) ||
        JSON.stringify(closed) !== '[16]' || ledger.inventory?.open_pr_inventory !== 1) {
      return simWorldFailure(`Unexpected triage: ${JSON.stringify({ rows, closed, inventory: ledger.inventory })}`);
    }
    return { ok: true };
  },
}];
