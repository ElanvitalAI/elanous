// The batch envelope comes from the in-process agent/capsule driver, not a handwritten result.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { capsuleScene } from '../fleet/subagent-capsule-path.js';
import { ledgerPath, loadFleetConductorPolicy, nodeHarvest, readLedger, type ConductorDeps, type ConductorPorts, type GoalRow, type Ledger } from '../../../kit/fleet-conductor/graph-nodes.js';
import type { SimWorldScenarioContext } from '../types.js';

export async function realSubagentHarvest(ctx: SimWorldScenarioContext) {
  for (const level of ['L2a', 'L2b'] as const) {
  const actual = await capsuleScene(join(ctx.universeRoot, `real-${level}`), false, undefined, level === 'L2a', undefined, 'https://github.com/sim/repo', level);
  const envelope = actual.result.envelopes[0];
  if (actual.childStarts !== 0 || actual.agents.length !== 1 || envelope?.state !== 'done')
    return { ok: false as const, diff: `${level} in-process batch expected one done agent and zero child starts, observed ${JSON.stringify({ childStarts: actual.childStarts, agents: actual.agents, envelope })}.` };
  const id = envelope.id;
  const dir = join(ctx.universeRoot, `real-${level}-conductor`); mkdirSync(dir, { recursive: true });
  const at = '2026-12-21T10:00:00.000Z';
  const g: GoalRow = { id, version: '0.4.24', priority: 'P0', title: 'Synthetic edit', kind: 'implement', world: 'elan-organ', done: 'Open a PR', route: 'goal', why: 'synthetic', at, status: 'placed', batch: 'batch', attempts: 0, triedHosts: [] };
  const ledger: Ledger = { goals: { [id]: g }, pregates: {}, batches: { batch: { id: 'batch', host: 'synthetic-worker', goals: [id], at, state: 'placed', account: null, executionPath: 'subagent', hostClass: 'local', goalKinds: { [id]: 'implement' } } } };
  const ports = { hosts: () => ['synthetic-worker'], prView: (number: number) => actual.requests[number - 1] ? { state: 'OPEN', ...actual.requests[number - 1] } : null, crossStatus: () => new Map(), preemptible: () => false, readBatch: () => JSON.stringify(actual.result) } as unknown as ConductorPorts;
  const d: ConductorDeps = { dir, now: new Date('2026-12-21T10:12:00.000Z'), ports, policy: loadFleetConductorPolicy(), runId: ctx.scenarioId };
  writeFileSync(ledgerPath(d), JSON.stringify(ledger));
  await nodeHarvest(d);
  const result = readLedger(d);
  const row = result.batches.batch?.outcomes?.[0];
  ctx.recorder.event('real-subagent.harvest', { level, row, goal: result.goals[id] });
  if (row?.goal !== id || row.body !== 'subagent')
    return { ok: false as const, diff: `Real ${level} harvest expected subagent outcome for ${id}, observed ${JSON.stringify(row ?? null)}.` };
  const request = actual.requests[0];
  if (actual.requests.length !== 1 || request?.isDraft !== true || !request.head || request.head === actual.originalBase)
    return { ok: false as const, diff: `Real ${level} batch expected one draft for a new commit, observed ${JSON.stringify({ requests: actual.requests, base: actual.originalBase })}.` };
  }
  const refused = await capsuleScene(join(ctx.universeRoot, 'real-L2a-refused'), false, undefined, true, undefined, 'https://github.com/sim/repo', 'L2a', true);
  const refusedEnv = refused.result.envelopes[0];
  const outcomesPath = join(ctx.universeRoot, 'real-L2a-refused', 'state', 'capsule-workspace-outcomes.jsonl');
  const refusedOutcome = existsSync(outcomesPath)
    ? JSON.parse(readFileSync(outcomesPath, 'utf8').trim().split('\n').at(-1)!) as { outcome?: string; patchBytes?: number }
    : null;
  if (refusedEnv?.state !== 'failed' || !refusedEnv.summary.includes('draft PR failed: Synthetic PR door refusal')
    || refusedOutcome?.outcome !== 'committed' || !(refusedOutcome?.patchBytes && refusedOutcome.patchBytes > 0)) {
    return { ok: false as const, diff: `Real L2a PR refusal expected committed outcome and preserved patch, observed ${JSON.stringify({ refusedEnv, refusedOutcome })}.` };
  }
  return { ok: true as const };
}
