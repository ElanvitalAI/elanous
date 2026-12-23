import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodeCards, nodePlace, readLedger, type BatchGoalRow, type ConductorDeps, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { setOpsValue } from '../../../kit/ops-values/live.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const root = ctx.universeRoot, dir = join(root, 'fleet', 'conductor');
  mkdirSync(dir, { recursive: true });
  for (const [key, value] of [['body-wrap.yaml#live', '1'], ['body-wrap.yaml#only_goal', 'all']] as const) {
    const result = await setOpsValue({ key, value, by: 'OP', why: 'sim', untilMs: Date.now() + 60_000 }, { stateRoot: root });
    assert.ok(result.ok, result.error);
  }
  const now = new Date('2026-12-23T07:00:00.000Z');
  const goal: GoalRow = { id: 'EMPTY-REPAIR', version: '0.4.24', kind: 'implement', world: 'fleet', priority: 'P0',
    title: 'Empty work item #50751', done: '', route: 'goal', why: '', status: 'verified', attempts: 0,
    at: now.toISOString(), triedHosts: [], goal: '' };
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [goal.id]: goal }, batches: {}, pregates: {} }));
  let searches = 0; const launched: BatchGoalRow[][] = [], mail: string[] = [];
  const ports = {
    boards: () => ['0.4.24'], throughput: () => ({ lands: 1, target: 1 }), boardList: () => ({ items: [] }), boardSet: () => true,
    brain: async () => null, hosts: () => ['hand-1'],
    batchHost: () => ({ host: 'hand-1', hostname: 'hand-1', cpus: 16, ncpu: 16, load1: 0, totalRamMb: 65536, freeRamMb: 60000, memAvailGb: 60 }),
    accountPin: () => ({ account: 'acc-1', why: 'sim' }),
    launch: (_host: string, _batch: string, goals: readonly BatchGoalRow[]) => { launched.push([...goals]); return { ok: true, detail: 'ok' }; },
    readBatch: () => null, pregateStart: () => ({ ok: true, detail: 'ok' }), pregatePoll: () => null, prReady: () => true,
    mail: (_key: string, _from: string, _to: string, body: string) => { mail.push(body); return true; }, openPrs: () => [],
    mergedFiles: () => { searches++; return []; }, reviewFindings: () => [],
  } as unknown as ConductorPorts;
  const deps: ConductorDeps = { dir, now, runId: 'sim-evidence-repair', policy: loadFleetConductorPolicy(), ports };
  const placed = nodePlace(deps);
  const ledger = readLedger(deps);
  assert.equal(placed.outcome, 'none');
  assert.equal(launched.length, 0);
  assert.equal(Object.keys(ledger.batches).length, 0);
  assert.equal(ledger.goals[goal.id]!.status, 'card', 'empty evidence must be returned for upper handling');
  assert.match(ledger.goals[goal.id]!.why, /evidence/i);
  const afterFirst = searches;
  assert.equal(afterFirst, 1, 'one evidence search');
  nodePlace({ ...deps, now: new Date(+now + 60_000) });
  assert.equal(searches, afterFirst, 'subsequent tick must not repeat evidence search');
  nodeCards(deps);
  assert.equal(readLedger(deps).goals[goal.id]!.status, 'carded');
  assert.equal(mail.length, 1);
  assert.match(mail[0]!, /EMPTY-REPAIR.*evidence/i);
  ctx.recorder.event('body-wrap-evidence-repair', { searches, launches: launched.length, status: 'carded' });
  return { ok: true };
}
export const simWorldScenarios: SimWorldScenario[] = [{ id: 'BODY-WRAP-EVIDENCE-REPAIR', title: 'Empty evidence returns once without a seat', run }];
