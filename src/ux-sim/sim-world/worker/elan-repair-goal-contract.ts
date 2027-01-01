// SIM-WORLD worker · ELAN-REPAIR-GOAL-CONTRACT-MISSING (0.4.13 P0).
// Done-when: a PR the land graph refuses for a terra FAIL (review-must-fix) reaches a hand host as ONE land repair goal the
// conductor's verify node and the host's launch lint accept — two Elans repairing the same PR join one goal, never two.
//
// S: 12-12 13:39 KST lands 5/h · the 1st refusal «review fail by terra on this head» × 15 on 7 PRs. The fixing path was cut: the
//    fleet conductor's ledger held 169 Elan land repair goals, every one «goal-rejected (contract missing)», 0 placed — the overflow
//    door wrote the Elan's unit as a contractless implement row, the conductor rewrote it from the implement template (no contract)
//    and its verify node refused it.
// The scene starts at the REAL former (formLandRepairUnits over the shipped land-repair organ: terra FAIL refusals whose heads already
// have a green pregate receipt — the r1 gap: the former used to skip them «already green»), then the REAL door (conductorOverflowFleet
// with the repair option built from the shipped policies, as elan-cli builds it) and the REAL conductor nodes (route → write → verify → place · src/kit/fleet-conductor/graph-nodes.ts) with fake ports, then
// runs the SAME launch lint `eln mission run` runs over the launched goal. Every expectation is a literal.
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { conductorOverflowFleet } from '../../../kit/fleet-conductor/external-goal.js';
import { loadFleetConductorPolicy, nodePlace, nodeRoute, nodeVerify, nodeWrite, readLedger, type BatchGoalRow, type ConductorDeps, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { formLandRepairUnits } from '../../../kit/elan-organ/form-source.js';
import { loadOrgans } from '../../../kit/elan-organ/spec.js';
import { contractFromDocument } from '../../../kit/goal-contract/index.js';
import { lintPrinciples, loadPrinciplesPolicy } from '../../../kit/principles-lint/index.js';
import { loadRepairCellPolicy, repairCellContract, repairClaimOf } from '../../../land-graph/repair-cell.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const NOW = new Date('2026-12-12T04:40:00.000Z');
const HOST = 'spot-aws-sim-0002';
const PR = 45578;
const HEAD = 'bf8a81db9cd4c89a2cff3ed2f794e6e891d68a65';
/** terra FAIL refusals (review-must-fix) — every head already has a green pregate receipt · one pregate-red control on a green head */
const REFUSED = [
  { pr: PR, head: HEAD, cls: 'review-must-fix' },
  { pr: 45486, head: '930f87c60b2c'.padEnd(40, '0'), cls: 'review-must-fix' },
  { pr: 45584, head: '95d58448868d'.padEnd(40, '0'), cls: 'review-must-fix' },
  { pr: 45282, head: '0f92ce7e91bb'.padEnd(40, '0'), cls: 'pregate-red' },
];

const launchRefusals = (goal: string): string[] =>
  lintPrinciples('launch', { subject: 'goal', id: 'mission run', evidenceTags: [], contract: contractFromDocument(goal), goalText: goal, repoRoot: process.cwd() },
    loadPrinciplesPolicy(), { now: NOW }).filter(f => f.level === 'refuse').map(f => f.rule);

export interface ElanRepairGoalResult {
  readonly formed: string[];
  readonly skipped: string[];
  readonly spawned: string[];
  readonly rowsForPr: string[];
  readonly launched: string[];
  readonly launchedRefusals: string[];
  readonly rejectedEvents: number;
  readonly claim: string;
}

export async function runElanRepairGoalScene(root: string): Promise<ElanRepairGoalResult> {
  const policy = loadFleetConductorPolicy();
  const rp = loadRepairCellPolicy();
  const rk = policy.board.kinds.find(k => k.repairsPr)!;
  const claim = (pr: number, cls: string): string | null => repairClaimOf(rp, pr, cls);
  const repair = { prefix: rk.prefix, kind: rk.kind, contract: (id: string, pr: number, cls: string) => repairCellContract(id, pr, cls, claim(pr, cls)),
    done: (pr: number, cls: string) => claim(pr, cls) ?? `#${pr} is no longer refused for ${cls}` };
  const dir = join(root, 'loop-agents', 'fleet-conductor');
  mkdirSync(dir, { recursive: true });
  const spec = loadOrgans().find(x => x.name === 'land-repair')!.spec!;
  const at = new Date(NOW.getTime() - 10 * 60_000).toISOString();
  const f = await formLandRepairUnits(spec, NOW, {
    rows: () => REFUSED.map(r => ({ ...r, at, why: r.cls === 'review-must-fix' ? 'review fail by terra on this head' : 'pregate RED: ratchet=1', nextOwner: 'COS' })),
    laneTouched: () => new Set(), tried: () => new Set(),
    greenReceipt: (pr, head) => `${pr}-${head.slice(0, 12)}-msb1`,
    pr: async (pr) => ({ state: 'OPEN', isDraft: false, headRefOid: REFUSED.find(r => r.pr === pr)!.head }),
    needsNewHead: (cls) => (rp.reviewClasses ?? []).includes(cls),
  });
  const unit = `${f.units.find(u => u.id === String(PR))?.goal ?? '(not formed)'}\nrepo: /repo\ngate: pregate\ndone when: probe:pr-ready`;
  const spawned: string[] = [];
  for (const elan of ['elan-land-repair-task-193', 'elan-land-repair-task-194']) {
    const fleet = conductorOverflowFleet({ dir, staleMin: 30, policy: {} as never, world: 'ops', version: 'elan', now: () => NOW, runId: elan, repair });
    const r = await fleet.spawn({ target: 'child-harness', goal: unit, owner: elan, params: { elan } } as never);
    spawned.push(r.ok ? r.workerId : `refused:${r.refused}`);
  }
  const launches: Array<{ host: string; goals: BatchGoalRow[] }> = [];
  const ports: ConductorPorts = {
    boards: () => ['0.4.13'], throughput: () => ({ lands: 5, target: 30 }), boardList: () => [], boardSet: () => true,
    brain: async () => null, hosts: (purpose) => (purpose === 'ta-launch' ? [HOST] : []), preemptible: () => false,
    accountPin: () => ({ account: null, why: 'sim' }),
    launch: (host: string, _b: string, goals: readonly BatchGoalRow[]) => { launches.push({ host, goals: [...goals] }); return { ok: true, detail: 'launched' }; },
    readBatch: () => null, pregateStart: () => ({ ok: true, detail: 'sim' }), pregatePoll: () => null, prReady: () => false, mail: () => false,
    // FLEET-NO-PUSH-FOREIGN-PR: the repaired PRs are the fleet's own branches
    prView: (pr: number) => ({ state: 'OPEN', isDraft: true, head: 'a'.repeat(40), branch: `fleet/land-repair-${pr}`, title: `fleet: repair ${pr}`, labels: [] }),
  };
  const d: ConductorDeps = { now: NOW, dir, runId: 'sim-elan-repair-goal', policy, ports };
  nodeRoute(d); await nodeWrite(d); nodeVerify(d); nodePlace(d);
  const l = readLedger(d);
  const events = readFileSync(join(dir, 'events.jsonl'), 'utf8').split('\n').filter(Boolean).map(x => JSON.parse(x) as { kind?: string });
  const goals = launches.flatMap(x => x.goals);
  const c = contractFromDocument(goals[0]?.goal ?? '');
  return {
    formed: f.units.map(u => u.id),
    skipped: f.skipped.map(x => `${x.pr}:${x.why.split(' (')[0]}`),
    spawned,
    rowsForPr: Object.keys(l.goals).filter(k => k.includes(String(PR))),
    launched: launches.flatMap(x => x.goals.map(g => `${x.host}:${g.id}`)),
    launchedRefusals: goals.flatMap(g => launchRefusals(g.goal ?? '')),
    rejectedEvents: events.filter(e => e.kind === 'goal-rejected').length,
    claim: 'value' in c ? c.value.core[0]!.claim : `no contract: ${c.error}`,
  };
}

const EXPECTED: ElanRepairGoalResult = {
  formed: ['45486', '45578', '45584'],
  skipped: ['45282:the same head is already green'],
  spawned: ['conductor:LAND-REPAIR-45578', 'conductor:LAND-REPAIR-45578#elan-land-repair-task-194'],
  rowsForPr: ['LAND-REPAIR-45578'],
  launched: [`${HOST}:LAND-REPAIR-45578`],
  launchedRefusals: [],
  rejectedEvents: 0,
  claim: 'a new head of #45578 clears the blocking review: its review passes, or each out-of-scope must-fix finding has a [review-over-strict] reason posted after the review · proved by running the repaired behaviour, never by a commit or a merge of the branch',
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-REPAIR-GOAL-CONTRACT-MISSING',
  title: 'A terra FAIL PR becomes one land repair goal with its contract · passes verify and the launch lint · placed',
  async run(ctx): Promise<SimWorldScenarioOutcome> {
    const got = await runElanRepairGoalScene(ctx.universeRoot);
    ctx.recorder.event('conductor.elan-repair-goal', { ...got });
    return JSON.stringify(got) === JSON.stringify(EXPECTED)
      ? { ok: true }
      : { ok: false, reason: 'elan repair goal contract', diff: `expected ${JSON.stringify(EXPECTED)} got ${JSON.stringify(got)}` };
  },
}];
