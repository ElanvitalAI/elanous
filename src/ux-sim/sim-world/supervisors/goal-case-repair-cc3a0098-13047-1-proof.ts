import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodePlace, nodeHarvest, readLedger, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const ownerHead = '86e469ff43d6e157eef116a3fe39ee4b210b5f16';
const branch = 'OP/gh-governor-refresh-timeout';
const proposalBranch = 'fleet/proposal-45880-86e469ff43d6';
const goalId = 'LAND-REPAIR-45880';
const good = 'CHILD_RESULT LAND-REPAIR-45880 pr=46001 head=bbbbbbb';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CASE-REPAIR-CC3A0098-13047-1-PROOF',
  title: 'Proposal verification explains the failed condition',
  async run(ctx) {
    const cases: Array<{ result: string; reason: string; view?: Record<string, unknown> | null }> = [
      { result: 'no structured result', reason: 'missing structured result' },
      { result: 'CHILD_RESULT OTHER pr=46001 head=bbbbbbb', reason: 'result goal ID mismatch' },
      { result: 'CHILD_RESULT LAND-REPAIR-45880 pr=none', reason: 'missing proposal PR number' },
      { result: 'CHILD_RESULT LAND-REPAIR-45880 pr=45880 head=bbbbbbb', reason: 'owner PR returned instead of proposal' },
      { result: good, reason: 'proposal PR view unavailable', view: null },
      { result: good, reason: 'proposal PR is not open', view: { state: 'CLOSED' } },
      { result: good, reason: 'proposal PR is not a draft', view: { isDraft: false } },
      { result: good, reason: 'unexpected proposal branch', view: { branch: 'wrong' } },
      { result: good, reason: 'unexpected proposal base', view: { base: 'wrong' } },
      { result: 'CHILD_RESULT LAND-REPAIR-45880 pr=46001', reason: 'reported head missing' },
      { result: 'CHILD_RESULT LAND-REPAIR-45880 pr=46001 head=oops', reason: 'reported head invalid' },
      { result: 'CHILD_RESULT LAND-REPAIR-45880 pr=46001 head=aaaaaaa', reason: 'reported head mismatch' },
      { result: good, reason: 'success' },
    ];
    const policy = loadFleetConductorPolicy();
    let placedLedger = '';
    for (const [i, c] of cases.entries()) {
      const dir = join(ctx.universeRoot, ctx.engine, `proposal-${i}`); mkdirSync(dir, { recursive: true });
      const now = new Date('2026-12-12T22:54:28Z');
      const goal = { id: goalId, title: 'land repair #45880: stale-head', version: 'sim', kind: 'land-repair', world: 'land', priority: 'P0', route: 'goal', done: '', why: '', status: 'verified', attempts: 0, at: now.toISOString(), triedHosts: [], goal: policy.templates['land-repair']!.split('{{id}}').join(goalId) };
      writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [goalId]: goal }, batches: {} }));
      writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'sim-run', paths: { local: { 'land-repair': 'mission' }, spot: {} }, limited: {} }));
      const comments: number[] = [], launches: unknown[] = [];
      const ports = {
        prView: (pr: number) => pr === 45880 ? { state: 'OPEN', isDraft: false, head: ownerHead, branch, title: '[OP] p0 fix: repair (LAND-REPAIR-45880)', labels: [] }
          : pr === 46001 && c.view !== null ? { state: 'OPEN', isDraft: true, head: 'b'.repeat(40), branch: proposalBranch, base: 'main', title: 'proposal', labels: [], ...c.view } : null,
        prViewFault: () => c.view === null ? 'HTTP 404' : '',
        hqLaneText: () => '', prComment: (pr: number) => { comments.push(pr); return true; },
        hosts: () => ['fleet-worker'], preemptible: () => false,
        missionAvailable: () => ({ door: 'native', why: 'synthetic' }), accountPin: () => ({ account: null, why: 'synthetic' }),
        launchMission: (...args: unknown[]) => { launches.push(args); return { ok: true, id: 'sim-mission' }; },
        readMission: () => ({ status: 'done', summary: c.result }),
      } as unknown as ConductorPorts;
      const d = { now, dir, policy: { ...policy, yield: { ...policy.yield, explorationShare: 0 } }, ports, runId: 'sim-run' };
      if (!placedLedger) {
        nodePlace(d);
        if (launches.length !== 1) return simWorldFailure(`case ${c.reason}: placement did not launch`, 'proposal placement');
        placedLedger = readFileSync(join(dir, 'ledger.json'), 'utf8');
      } else writeFileSync(join(dir, 'ledger.json'), placedLedger);
      const harvested = nodeHarvest(d);
      if (!Array.isArray(harvested.queued)) return simWorldFailure('harvest did not return a queue', 'proposal harvest queue');
      const queued = harvested.queued;
      const ledger = readLedger(d), row = ledger.goals[goalId]!;
      ctx.recorder.event('proposal-check', { reason: c.reason, status: row.status, summary: row.summary, comments });
      if (c.reason === 'success') {
        if (row.status !== 'done' || row.pr !== 46001 || comments.length !== 1 || comments[0] !== 45880 || queued.length !== 0)
          return simWorldFailure(JSON.stringify({ row, comments, queued: harvested.queued }), 'valid proposal and owner notification');
      } else if (!row.summary?.includes(c.reason) || row.status === 'done' || comments.length !== 0 || queued.length !== 0) {
        return simWorldFailure(JSON.stringify({ expected: c.reason, row, comments, queued: harvested.queued }), `unverified proposal: ${c.reason}`);
      }
    }
    return { ok: true };
  },
}];
