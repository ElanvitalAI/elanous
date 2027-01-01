// Real place/harvest nodes; synthetic world facts and worker receipts only.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { nodePlace, nodeHarvest, readLedger, loadFleetConductorPolicy, type ConductorDeps, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { executionYield } from '../../../kit/fleet-conductor/execution-yield.js';
import { contractDocumentBlock } from '../../../kit/goal-contract/index.js';
import { preflightBatchGoal, preflightBatchPlacement } from '../../../worker/fleet-batch-preflight.js';
import { loadFleetBatchPolicy, placeBatch } from '../../../worker/fleet-batch.js';
import { acceptBatchDispatch, batchDispatchEnv } from '../../../worker/fleet-batch-run-record.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const now = new Date('2026-12-21T20:20:00Z');
const proof = { kind: 'synthetic' as const, ref: 'bun test src/kit/fleet-conductor/graph-nodes.test.ts', status: 'exists' as const };
const text = contractDocumentBlock({ contract: 'goal-contract@1', goal: 'A',
  core: [{ id: 'C1', claim: 'Admission runs before dispatch', security4: 'unknown', proof }],
  edges: [{ id: 'E1', case: 'Worker identity drift', expect: 'pinned', proof }],
  universe: [{ id: 'U1', universe: 'test', event: 'Inject facts and worker refusal into place/harvest', proof }],
  sim: { device: 'fleet', status: 'exists' } });
const cases = ['happy', 'missing-test', 'missing-contract', 'hq', 'drift', 'mixed', 'partial', 'identity-died', 'unknown-dispatched', 'unknown-local'] as const;
type Case = typeof cases[number];

export function runPreflightScene(dir: string, mode: Case): SimWorldScenarioOutcome {
  mkdirSync(dir, { recursive: true });
  const host = { hostname: 'synthetic-worker', totalRamMb: 65536, freeRamMb: 60000, cpus: 8, load1: 0 };
  const hqs = [mode === 'hq' ? host.hostname : 'synthetic-hq'];
  const facts = { hosts: [...new Set([host.hostname, ...hqs])].map(host => ({ host })) };
  const goal: GoalRow = { id: 'A', version: '0.4.24', kind: 'implement', world: 'fleet', priority: 'P0', title: 'Preflight', done: '',
    route: 'goal', why: '', status: 'verified', attempts: 2, at: now.toISOString(), triedHosts: [],
    files: mode === 'missing-test' ? ['src/kit/fleet-conductor/graph-nodes.ts'] : ['src/kit/fleet-conductor/graph-nodes.ts', 'src/kit/fleet-conductor/graph-nodes.test.ts'], goal: mode === 'missing-contract' ? 'Implement the change' : text };
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { A: goal }, batches: {}, pregates: {} }));
  let launches = 0;
  let outcome: ReturnType<ConductorPorts['readBatch']> = '';
  const ports = {
    hosts: () => [host.hostname], batchHost: () => host,
    accountPin: () => ({ account: null, why: 'synthetic' }),
    capsulePreflight: (_host, goals) => ({
      goals: Object.fromEntries(goals.flatMap(g => {
        const { error } = preflightBatchGoal(g, process.cwd(), now);
        return error ? [[g.id, error]] : [];
      })),
      placement: preflightBatchPlacement(host, facts, hqs, loadFleetBatchPolicy()),
    }),
    launch: () => { launches++; return { ok: true, detail: 'synthetic worker accepted' }; },
    readBatch: () => outcome,
  } satisfies Partial<ConductorPorts>;
  const deps: ConductorDeps = { dir, now, runId: 'preflight-scene', policy: loadFleetConductorPolicy(), ports: ports as unknown as ConductorPorts };
  nodePlace(deps);
  let ledger = readLedger(deps);
  const batch = Object.values(ledger.batches)[0];
  const fail = (why: string): SimWorldScenarioOutcome => ({ ok: false, reason: why, diff: why });
  if (mode === 'missing-test' || mode === 'missing-contract') {
    const expected = mode === 'missing-test' ? 'code goal declares no *.test.* file' : 'core-edge-proof';
    return launches === 0 && !batch && ledger.goals.A?.status === 'routed' && ledger.goals.A.attempts === 2
      && ledger.goals.A.why.includes(expected) && ledger.goals.A.textRefused?.rewritten === true
      && ledger.goals.A.textRefused.why.includes(expected)
      ? { ok: true } : fail(`Placement failed to route ${mode} for rewriting: ${ledger.goals.A?.status}: ${ledger.goals.A?.why}`);
  }
  if (mode === 'hq') return launches === 0 && !batch ? { ok: true } : fail('Verified HQ accepted a capsule');
  if (launches !== 1 || !batch) return fail(`Valid goal was not placed: ${ledger.goals.A?.status}: ${ledger.goals.A?.why}`);
  if (mode === 'unknown-dispatched' || mode === 'unknown-local') {
    const dispatch = acceptBatchDispatch({ hqIdentity: 'unknown' as const }, { env: mode === 'unknown-local' ? {} : {
      [batchDispatchEnv.dispatched]: '1', [batchDispatchEnv.run]: batch.id,
    }, executionHost: host.hostname, goalIds: ['A'], ledgerDir: join(dir, 'runs') });
    const placement = placeBatch({ host, hqHost: hqs[0]!, hqIdentity: dispatch.identity.hqIdentity, byHost: {}, policy: loadFleetBatchPolicy() });
    return placement.mode === 'local' && dispatch.honored === (mode === 'unknown-dispatched') ? { ok: true } : fail('#49052 identity behavior regressed');
  }
  if (mode === 'happy') return { ok: true };
  if (mode === 'mixed' || mode === 'partial') {
    ledger.goals.B = { ...goal, id: 'B', status: 'placed', batch: batch.id, host: host.hostname };
    batch.goals.push('B'); batch.goalKinds!.B = 'implement';
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify(ledger));
  }
  outcome = JSON.stringify({ plan: { slots: { slots: 2 } }, envelopes: [
    { id: 'A', state: 'refused', summary: 'goal lint: code goal declares no *.test.* file', lane: 'launch' },
    ...(mode === 'mixed' ? [{ id: 'B', state: 'failed', summary: 'Tests failed after execution' }] : []),
  ] });
  if (mode === 'identity-died') outcome = { died: 'HQ identity unknown — refuse_local_on_hq requires a verified host' };
  if (mode === 'partial') {
    nodeHarvest(deps, host.hostname); nodeHarvest(deps, host.hostname);
    const complete = JSON.parse(outcome as string);
    complete.envelopes.push({ id: 'B', state: 'failed', summary: 'Tests failed after execution' });
    outcome = JSON.stringify(complete);
  }
  nodeHarvest(deps); nodeHarvest(deps);
  ledger = readLedger(deps);
  const rates = executionYield(Object.values(ledger.batches), '2026-12-01');
  const events = readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
  const refusals = events.filter(e => e.kind === 'capsule-preflight-refused');
  if (refusals.length !== 1 || refusals[0].batch !== batch.id || refusals[0].class !== (mode === 'identity-died' ? 'hq-identity' : 'goal-lint')) return fail('Expected exactly one classified batch refusal');
  if (ledger.goals.A?.attempts !== 2 || ledger.goals.A.status !== 'verified') return fail('Refusal spent an attempt or blocked retry');
  const yielded = (rates.local.implement?.capsule.goals ?? 0) + (rates.local.implement?.subagent.goals ?? 0);
  if (yielded !== (mode === 'mixed' || mode === 'partial' ? 1 : 0)) return fail('Execution yield counted a preflight refusal');
  nodePlace({ ...deps, now: new Date(+now + 60000) });
  return Number(launches) === 2 ? { ok: true } : fail('Refused goal did not re-place next tick');
}

export const simWorldScenarios: readonly SimWorldScenario[] = cases.map(mode => ({
  id: mode === 'happy' ? 'GOAL-CAPSULE-PREFLIGHT-AT-PLACEMENT-PROOF' : `CAPSULE-PREFLIGHT-${mode.toUpperCase()}`,
  title: `Capsule placement admission: ${mode}`,
  async run(ctx) {
    ctx.recorder.step(`place-harvest-${mode}`);
    const results = (mode === 'happy' ? cases : [mode]).map(c => runPreflightScene(join(ctx.universeRoot, c), c));
    const result = results.find(r => !r.ok) ?? { ok: true as const };
    ctx.recorder.event('capsule.preflight', { mode, ...result });
    return result;
  },
}));
