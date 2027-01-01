// FLEET-CONDUCTOR-PIN-AND-MISSION-RESULT (0.4.12 P0 · 12-11 live): the conductor path yielded 0 usable PRs from DSP supply-refill
// goals while OP's hand-launched pinned goals yielded 44–70%.
// ① a DSP row's `files` (the pin) never reached the batch goals.json — batchGoalFromRow wrote `files: []`.
// ② a native mission's prompt said «Submit the result line» without the line, and harvest read only a LAST line ^CHILD_RESULT —
//    six mission PRs on 12-11 (#45240 #45276 #45283 #45286 #45296 #45328) were carded «unclassified» and never queued for pregate.
import { expect, test } from 'bun:test';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { batchGoalFromRow, loadFleetConductorPolicy, nodeHarvest, nodePlace, readLedger, type BatchGoalRow, type ConductorPorts, type GoalRow } from './graph-nodes.js';
import { conductorTestDir } from './conductor-test-dir.js';
import { missionDoorFor, type MissionLaunch } from './mission-door.js';

const now = new Date('2026-12-11T09:00:00Z');
const at = now.toISOString();
const PIN = ['src/agent-substrate/self-review-cli.ts', 'src/kit/stage-ledger/review.ts', 'src/land-graph/train/review-dispatch.ts'];
// the row DSP supply-refill writes into the conductor ledger (src/kit/supply-refill/live.ts inject)
const dspRow = (id: string): GoalRow => ({
  id, version: '0.4.12', kind: 'implement', world: 'ops', priority: 'P0', title: `[OP] ${id}`, done: 'done', route: 'goal',
  why: `DSP supply-refill · pin high ${PIN.join(' · ')}`, status: 'verified', attempts: 0, at, goal: `[OP] ${id}\n\n## 바꿀 파일\n\n${PIN.join(' · ')}`,
  brain: 'llm', triedHosts: [], files: [...PIN],
});
const unexpected = () => { throw new Error('unexpected port'); };
const basePorts = (over: Partial<ConductorPorts>): ConductorPorts => ({
  boards: unexpected, throughput: unexpected, boardList: unexpected, boardSet: unexpected, brain: unexpected,
  readBatch: unexpected, pregateStart: unexpected, pregatePoll: unexpected, prView: () => null, prReady: unexpected, mail: unexpected,
  hosts: () => ['fleet-worker'], preemptible: () => false, accountPin: () => ({ account: null, why: 'sim' }),
  launch: unexpected, ...over,
});

test('PIN-AND-MISSION-RESULT C1: a DSP row with a pin reaches the capsule batch goals row with the same files', () => {
  const dir = conductorTestDir('fleet-pin-pass-');
  try {
    const goal = dspRow('REVIEW-NO-RUN-REASON-REQUIRED');
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [goal.id]: goal }, batches: {} }));
    writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'sim', paths: { local: { implement: 'capsule' }, spot: {} }, limited: {} }));
    const loaded = loadFleetConductorPolicy();
    const policy = { ...loaded, yield: { ...loaded.yield, capsuleShare: 0 } }; // 출처: 내부 문서 `SIMKIT` §4 — fixture turns the capsule share off for deterministic placement (was explorationShare)
    let sent: readonly BatchGoalRow[] = [];
    const ports = basePorts({
      missionAvailable: () => missionDoorFor({ nativeLogin: false, relayCli: false, relayEnabled: false, relayUrl: null }),
      launch: (_h, _b, goals) => { sent = goals; return { ok: true, detail: 'started' }; },
    });
    expect(nodePlace({ now, dir, policy, ports, runId: 'sim' }).outcome).toBe('placed');
    expect(sent.map(g => [g.id, g.files])).toEqual([[goal.id, PIN]]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('PIN-AND-MISSION-RESULT E1: a row without files (conductor-authored) still launches with files []', () => {
  const { files: _drop, ...row } = dspRow('AUTHORED');
  expect(batchGoalFromRow(row as GoalRow, 'text', null).files).toEqual([]);
  expect(batchGoalFromRow({ ...row, files: ['a.ts', '', 3 as unknown as string] } as GoalRow, 'text', null).files).toEqual(['a.ts']);
});

test('PIN-AND-MISSION-RESULT C2: the native mission prompt names the CHILD_RESULT line · a reply with a note after it is harvested', () => {
  const dir = conductorTestDir('fleet-mission-result-');
  try {
    const goal = dspRow('TRAIN-BOARD-RATCHETLESS-RECEIPT');
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [goal.id]: goal }, batches: {} }));
    writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'sim', paths: { local: { implement: 'mission' }, spot: {} }, limited: {} }));
    const loaded = loadFleetConductorPolicy();
    const policy = { ...loaded, yield: { ...loaded.yield, capsuleShare: 0 } }; // 출처: 내부 문서 `SIMKIT` §4 — fixture turns the capsule share off for deterministic placement (was explorationShare)
    let prompt = '';
    const ports = basePorts({
      missionAvailable: () => missionDoorFor({ nativeLogin: true, relayCli: false, relayEnabled: false, relayUrl: null }),
      readMission: () => ({ status: 'running', id: 'm-1' }),
      launchMission: (_h: string, _b: string, text: string, _l: MissionLaunch) => { prompt = text; return { ok: true, id: 'm-1' }; },
    });
    const d = { now, dir, policy, ports, runId: 'sim' };
    expect(nodePlace(d).outcome).toBe('placed');
    expect(readLedger(d).batches[readLedger(d).goals[goal.id]!.batch!]!.missionDoor).toBe('native');
    expect(prompt).toContain(`CHILD_RESULT ${goal.id} pr=<PR number or none> head=`);
    const head = 'a'.repeat(40);
    const harvested = nodeHarvest({ ...d, ports: { ...ports,
      readMission: () => ({ status: 'done', summary: `[#45328](https://github.com/o/r/pull/45328) · RED 0/1 → GREEN 2/2\nCHILD_RESULT ${goal.id} pr=45328 head=${head}\n관련 시험 41/42 통과.` }),
      prView: () => ({ state: 'OPEN', head, isDraft: false }),
    } });
    expect(harvested.queued).toEqual([45328]);
    expect(readLedger(d).goals[goal.id]!.status).not.toBe('autopsy');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
