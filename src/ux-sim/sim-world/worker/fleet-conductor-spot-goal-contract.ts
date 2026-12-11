// SIM-WORLD worker · FLEET-CONDUCTOR-SPOT-GOAL-CONTRACT (0.4.12 P0).
// Done-when: a board cell with a complete goal-contract@1 reaches a spot as a goal the launch lint accepts (its ## CONTRACT rides
// the goal) · a cell without one is refused at the conductor's verify node with one row naming it, and never launched.
//
// S: 12-11 00:4x KST four spot hosts sat idle while the conductor's own goals died seconds after launch — 27 hand missions
//    «mission startup failed before receipt» (launch.log: PrinciplesRefusedError principles-lint core-edge-proof @launch · Add one
//    ## CONTRACT section) and every capsule LAND-REPAIR goal the same. The cell had its contract; the goal text dropped it.
// The scene drives the REAL node bodies (read → route → write → verify → place · src/kit/fleet-conductor/graph-nodes.ts) and the
// shipped policies (fleet-conductor.yaml · principles-lint.yaml) with fake ports (board · spot host · launch), then runs the SAME
// launch lint `eln mission run` runs (lintPrinciples @launch over the launched goal text). Every expectation is a literal.
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodePlace, nodeRead, nodeRoute, nodeVerify, nodeWrite, readLedger, type BatchGoalRow, type ConductorDeps, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import type { BoardItem } from '../../../kit/fleet-conductor/index.js';
import { contractFromDocument } from '../../../kit/goal-contract/index.js';
import { lintPrinciples, loadPrinciplesPolicy } from '../../../kit/principles-lint/index.js';
import { simCellContract } from '../fleet/cell-contract.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const NOW = new Date('2026-12-11T15:50:00.000Z');
const SPOT = 'spot-aws-sim-0001';
const WITH = 'SIM-CONTRACTED-CELL';
const WITHOUT = 'SIM-CONTRACTLESS-CELL';

const cell = (id: string, extra: Partial<BoardItem> = {}): BoardItem =>
  ({ id, title: `${id} title`, status: 'yellow', priority: 'P0', doneCriterion: `${id} works`, owner: 'TC', dispatchKind: 'code', ...extra });

/** The launch lint `eln mission run` runs on a prompt (src/agent-mission/mission-out.ts) — refusals only. */
const launchRefusals = (goal: string): string[] =>
  lintPrinciples('launch', { subject: 'goal', id: 'mission run', evidenceTags: [], contract: contractFromDocument(goal), goalText: goal, repoRoot: process.cwd() },
    loadPrinciplesPolicy(), { now: NOW }).filter(f => f.level === 'refuse').map(f => f.rule);

export interface SpotGoalContractResult {
  readonly launched: string[];
  readonly launchedRefusals: string[];
  readonly contractlessStatus: string;
  readonly rejectedEvents: number;
  readonly withoutContractRefusals: string[];
}

export async function runSpotGoalContractScene(root: string): Promise<SpotGoalContractResult> {
  const launches: Array<{ host: string; goals: BatchGoalRow[] }> = [];
  const board = [cell(WITH, { contract: simCellContract(WITH) }), cell(WITHOUT)];
  const ports: ConductorPorts = {
    boards: () => ['0.4.12'], throughput: () => ({ lands: 9, target: 30 }), boardList: () => board.map(x => ({ ...x })), boardSet: () => true,
    brain: async () => null, hosts: (purpose) => (purpose === 'ta-launch' ? [SPOT] : []), preemptible: () => true,
    accountPin: () => ({ account: null, why: 'sim' }),
    launch: (host: string, _b: string, goals: readonly BatchGoalRow[]) => { launches.push({ host, goals: [...goals] }); return { ok: true, detail: 'launched' }; },
    readBatch: () => null, pregateStart: () => ({ ok: true, detail: 'sim' }), pregatePoll: () => null, prView: () => null, prReady: () => false, mail: () => false,
  };
  const d: ConductorDeps = { now: NOW, dir: join(root, 'loop-agents', 'fleet-conductor'), runId: 'sim-spot-goal-contract', policy: loadFleetConductorPolicy(), ports };
  mkdirSync(d.dir, { recursive: true });
  await nodeRead(d); nodeRoute(d); await nodeWrite(d); nodeVerify(d); nodePlace(d);
  const goals = launches.flatMap(l => l.goals);
  const l = readLedger(d);
  const events = readFileSync(join(d.dir, 'events.jsonl'), 'utf8').split('\n').filter(Boolean).map(x => JSON.parse(x) as { kind?: string; id?: string });
  // the bug's shape: the same goal text without its ## CONTRACT is what the host refused
  const stripped = (goals.find(g => g.id === WITH)?.goal ?? '').split('## CONTRACT')[0]!;
  return {
    launched: goals.map(g => `${launches.find(x => x.goals.includes(g))!.host}:${g.id}`),
    launchedRefusals: goals.flatMap(g => launchRefusals(g.goal ?? '')),
    contractlessStatus: l.goals[WITHOUT]?.status ?? 'absent',
    rejectedEvents: events.filter(e => e.kind === 'goal-rejected' && e.id === WITHOUT).length,
    withoutContractRefusals: launchRefusals(stripped),
  };
}

const EXPECTED: SpotGoalContractResult = {
  launched: [`${SPOT}:${WITH}`],
  launchedRefusals: [],
  contractlessStatus: 'card',
  rejectedEvents: 1,
  withoutContractRefusals: ['core-edge-proof'],
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FLEET-CONDUCTOR-SPOT-GOAL-CONTRACT',
  title: 'A contracted cell reaches a spot as a goal the launch lint accepts · a contractless cell is refused at verify',
  async run(ctx): Promise<SimWorldScenarioOutcome> {
    const got = await runSpotGoalContractScene(ctx.universeRoot);
    ctx.recorder.event('conductor.spot-goal-contract', { ...got });
    return JSON.stringify(got) === JSON.stringify(EXPECTED)
      ? { ok: true }
      : { ok: false, reason: 'spot goal contract', diff: `expected ${JSON.stringify(EXPECTED)} got ${JSON.stringify(got)}` };
  },
}];
