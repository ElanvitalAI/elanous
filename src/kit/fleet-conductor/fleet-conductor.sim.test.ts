// FLEET-CONDUCTOR-AS-ELAN — focused tests: the pure verbs against the shipped policy (literal expectations) ⊕ the fleet scene
// (graph file walked over the real node bodies with fake ports · src/ux-sim/sim-world/fleet/fleet-conductor-as-elan.ts).
import { admittedWorkers } from '../../ux-sim/sim-world/fleet/admitted-workers.js';
import { describe, expect, test } from 'bun:test';
import { contractFromDocument } from '../goal-contract/index.js';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from '../../ux-sim/sim-world/fleet/fleet-conductor-as-elan.js';
import { simWorldScenarios as boardLaunchScenarios } from '../../ux-sim/sim-world/fleet/fleet-conductor-board-launch.js';
import { simWorldScenarios as lookaheadScenarios } from '../../ux-sim/sim-world/fleet/fleet-conductor-lookahead.js';
import { simWorldScenarios as yieldScenarios } from '../../ux-sim/sim-world/fleet/fleet-yield-capacity-mix.js';
import { simWorldScenarios as poolGateRoomScenarios } from '../../ux-sim/sim-world/fleet/pool-gate-room.js';
import type { SimWorldScenarioContext } from '../../ux-sim/sim-world/types.js';
import { conductorTestDir } from './conductor-test-dir.js';
import { DEAD_BATCH_OUT, isPublicationBranchCollision, loadFleetConductorPolicy, nodePlace, nodeRoute, nodeWrite, publishWithFreshBranch, readLedger, type ConductorPorts } from './graph-nodes.js';
import { elanGoalId } from './external-goal.js';
import { simCellContract } from '../../ux-sim/sim-world/fleet/cell-contract.js';
import {
  boardCellWhy,
  capacityAskOf, contractFor, featureWant, mergeCapacityAsk, mixBatch, roomWhy,
  branchOf, childResultOf, graphOpenedPrOf, classifyEnvelope, fleetCheckoutScript, evidenceDone, nextPregateHost, parseBatchOut, pickCandidates, pregateVerdict, routeCandidate, verifyGoal, writeGoal,
} from './index.js';

const policy = loadFleetConductorPolicy();

test('publication collision keeps the finished head and reports non-collision push errors', () => {
  const head = 'f'.repeat(40);
  const desired = 'fleet/implement-case-repair-c792e6e4';
  const occupiedHead = 'a'.repeat(40);
  const reads: string[] = [];
  const pushes: string[] = [];
  const result = publishWithFreshBranch(
    desired,
    branch => {
      reads.push(branch);
      return { status: 0, stdout: branch === desired ? `${occupiedHead}\trefs/heads/${branch}\n` : '' };
    },
    branch => { pushes.push(`${head}:refs/heads/${branch}`); return { status: 0, stdout: '' }; },
  );
  expect(result).toEqual({ ok: true, branch: `${desired}-2` });
  expect(reads).toEqual([desired, `${desired}-2`]);
  expect(pushes).toEqual([`${head}:refs/heads/${desired}-2`]);

  const racedPushes: string[] = [];
  expect(publishWithFreshBranch(
    'fleet/sim-scene-case-repair-c792e6e4',
    () => ({ status: 0, stdout: '' }),
    branch => {
      racedPushes.push(branch);
      return branch.endsWith('-2') ? { status: 0, stdout: '' } : { status: 1, stderr: 'rejected (non-fast-forward)' };
    },
  )).toEqual({ ok: true, branch: 'fleet/sim-scene-case-repair-c792e6e4-2' });
  expect(racedPushes).toEqual(['fleet/sim-scene-case-repair-c792e6e4', 'fleet/sim-scene-case-repair-c792e6e4-2']);
  expect(isPublicationBranchCollision({ status: 1, stderr: 'rejected (non-fast-forward)' })).toBe(true);

  const authPushes: string[] = [];
  const auth = publishWithFreshBranch(desired, () => ({ status: 0, stdout: '' }), branch => {
    authPushes.push(branch);
    return { status: 128, stderr: 'Permission denied (publickey)' };
  });
  expect(auth.ok).toBe(false);
  if (auth.ok) throw new Error('auth failure was not reported');
  expect(auth.step).toBe('push');
  expect(authPushes).toEqual([desired]);
  expect(isPublicationBranchCollision({ status: 128, stderr: 'Permission denied (publickey)' })).toBe(false);
});

test('pool gate room scene and shipped policy contracts', async () => {
  const conductor = readFileSync('graphs/policies/fleet-conductor.yaml', 'utf8');
  const pack = readFileSync('src/ux-sim/worlds/packs/fleet/pool-gate-room.yaml', 'utf8');
  const expected = JSON.parse(readFileSync('src/ux-sim/worlds/expect/fleet/pool-gate-room.json', 'utf8'));
  expect(conductor).not.toMatch(/^\s*per_host:/m);
  expect(pack).toContain('id: POOL-GATE-ROOM');
  expect(pack).toContain('module: src/ux-sim/sim-world/fleet/pool-gate-room.ts');
  expect(expected.entries['fleet/POOL-GATE-ROOM'].expect).toBe('green');
  expect(poolGateRoomScenarios[0]!.id).toBe('POOL-GATE-ROOM');
  const root = mkdtempSync(join(tmpdir(), 'pool-gate-contract-'));
  try {
    const events: Array<{ ok: boolean }> = [];
    const ctx = { universeRoot: root, recorder: { step: () => undefined, event: (_k: string, v: unknown) => events.push(v as { ok: boolean }) } } as unknown as SimWorldScenarioContext;
    expect(await poolGateRoomScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events).toHaveLength(1);
    expect(events[0]!.ok).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

describe('fleet conductor verbs', () => {
  test('the project documents of Design and the Windows cells a scene can prove are offered, those that need a real PC are not', () => {
    const p = loadFleetConductorPolicy(), why = (id: string) => boardCellWhy({ id, priority: 'P0', status: 'yellow', doneCriterion: '', contract: simCellContract(id) }, new Set<string>(), p, 0);
    expect(['DOCS-SET-CHECK', 'WIN-HAND-READS-A-TABLE', 'RTCU-WIN-ARM64-HAND', 'WIN-INSTALL-STAGED-SWAP'].map(why)).toEqual([null, null, 'skip-id', 'skip-id']);
  });
  test('candidates: wanted priority ⊕ status · completed evidence · not skipped · not taken · P0 first · land repair before a scene', () => {
    const items = [
      { id: 'X-P1', priority: 'P1', status: 'yellow', doneCriterion: '' },
      { id: 'X-P0', priority: 'P0', status: 'yellow', doneCriterion: '' },
      { id: 'BACKLOG-A', priority: 'P0', status: 'yellow', doneCriterion: '' },
      { id: 'X-EV', priority: 'P0', status: 'yellow', doneCriterion: 'see eln sim run ops/X-EV' },
      // 0387b651c0: a planned command remains eligible; only completed PR evidence excludes a cell.
      { id: 'X-PASSED', priority: 'P0', status: 'yellow', doneCriterion: '완료 증거 명령: eln sim run ops/X-PASSED --cell X-PASSED (sim 장면 PR #7 · 착지 뒤 유효)' },
      { id: 'X-TAKEN', priority: 'P0', status: 'yellow', doneCriterion: '' },
      { id: 'X-GREEN', priority: 'P0', status: 'green', doneCriterion: '' },
      { id: 'LAND-REPAIR-42432', priority: 'P0', status: 'yellow', doneCriterion: '' },
    ];
    const c = pickCandidates('0.4.5', items, new Set(['X-TAKEN']), policy, 10);
    expect(c.map(x => [x.id, x.kind, x.world])).toEqual([['LAND-REPAIR-42432', 'land-repair', 'land'], ['X-P0', 'implement', 'ops'], ['X-EV', 'implement', 'ops'], ['X-P1', 'implement', 'ops']]);
  });

  test('candidates: wanted priority ⊕ status · no evidence · not skipped · not taken · P0 first · land repair before a scene', () => {
    const items = [
      { id: 'X-P1', priority: 'P1', status: 'yellow', doneCriterion: '' },
      { id: 'X-P0', priority: 'P0', status: 'yellow', doneCriterion: '' },
      { id: 'BACKLOG-A', priority: 'P0', status: 'yellow', doneCriterion: '' },
      { id: 'X-EV', priority: 'P0', status: 'yellow', doneCriterion: 'proof: eln sim run ops/X-EV (sim 장면 PR #7)' },
      { id: 'X-PLANNED', priority: 'P1', status: 'yellow', doneCriterion: 'see eln sim run ops/X-PLANNED' }, // a planned proof is no proof (#51574)
      { id: 'X-TAKEN', priority: 'P0', status: 'yellow', doneCriterion: '' },
      { id: 'X-GREEN', priority: 'P0', status: 'green', doneCriterion: '' },
      { id: 'LAND-REPAIR-42432', priority: 'P0', status: 'yellow', doneCriterion: '' },
    ];
    const c = pickCandidates('0.4.5', items, new Set(['X-TAKEN']), policy, 10);
    expect(c.map(x => [x.id, x.kind, x.world])).toEqual([['LAND-REPAIR-42432', 'land-repair', 'land'], ['X-P0', 'implement', 'ops'], ['X-P1', 'implement', 'ops'], ['X-PLANNED', 'implement', 'ops']]);
  });

  test('goal floor refuses a contract for a different goal', () => {
    const cand = { id: 'OP-Y', version: '0.4.5', priority: 'P0', title: 'small fix', done: '', kind: 'sim-scene', world: 'ops', contract: { ...simCellContract('OP-Y'), goal: 'OTHER' } };
    const goal = writeGoal(cand, 'Make it so.', policy);
    expect(verifyGoal('OP-Y', goal, policy)).toContain('contract: goal OTHER does not match OP-Y');
  });

  test('a contract whose goal line is a sentence starts under the id of its cell', () => {
    const contract = { ...simCellContract('OP-Y'), goal: 'the studio list opens with the entries the server sends' };
    const goal = writeGoal({ id: 'OP-Y', version: '0.4.29', priority: 'P0', title: 't', done: '', kind: 'implement', world: 'ops', contract }, 'Do it.', policy);
    expect(contractFromDocument(goal)).toEqual({ value: { ...contract, goal: 'OP-Y' } });
    expect(verifyGoal('OP-Y', goal, policy)).toEqual([]);
  });

  test('an asked goal keeps the claims of the cell it names when it is written anew or split', () => {
    const id = elanGoalId('ask', 'run-47d18494'), original = { ...simCellContract('SOME-CELL'), goal: 'SOME-CELL' };
    for (const own of [id, `${id}-1`]) {
      const goal = writeGoal({ id: own, version: '0.4.28', priority: 'P0', title: 't', done: '', kind: 'implement', world: 'ops', contract: original }, 'Do it.', policy);
      expect(contractFromDocument(goal)).toEqual({ value: { ...original, goal: own } });
      expect(verifyGoal(own, goal, policy)).toEqual([]);
    }
    // a cell of the board that names another goal is still a mistake
    expect(contractFor('SOME-OTHER-CELL', original, policy)).toBe(original);
  });

  test('a PR repair goal carries the taken-over contract under its own id · claims and proofs stay', () => {
    const original = { ...simCellContract('OTHER'), goal: 'OTHER' };
    const cand = { id: 'LAND-REPAIR-91001', version: '0.4.25', priority: 'P0', title: 't', done: '', kind: 'land-repair', world: 'land', contract: original };
    const goal = writeGoal(cand, 'Fix it.', policy);
    expect(contractFromDocument(goal)).toEqual({ value: { ...original, goal: 'LAND-REPAIR-91001' } });
    expect(verifyGoal('LAND-REPAIR-91001', goal, policy)).toEqual([]);
  });

  test('route: organ live → decompose · RFC → human · else goal', () => {
    expect(routeCandidate({ id: 'ELAN-ORGAN-LIVE-STARTELAN', title: 't', done: '' }, policy).route).toBe('decompose');
    expect(routeCandidate({ id: 'OP-X', title: 'pick the RFC', done: '' }, policy).route).toBe('human');
    expect(routeCandidate({ id: 'OP-Y', title: 'small fix', done: '' }, policy).route).toBe('goal');
  });

  test('write ⊕ verify: a filled template passes the contract · a broken goal names what is missing', () => {
    const cand = { id: 'OP-Y', version: '0.4.5', priority: 'P0', title: 'small fix', done: '', kind: 'sim-scene', world: 'ops', contract: simCellContract('OP-Y') };
    const goal = writeGoal(cand, 'Make it so.', policy);
    expect(branchOf(cand)).toBe('fleet/sim-scene-op-y');
    expect(goal).toContain("git checkout -B fleet/sim-scene-op-y origin/main && git checkout -b fleet/sim-scene-op-y-$(bun -e 'process.stdout.write(crypto.randomUUID())')");
    expect(goal).toContain('Task: Make it so.');
    expect(verifyGoal('OP-Y', goal, policy)).toEqual([]);
    expect(verifyGoal('OP-Y', 'just do it {{brief}}', policy)).toEqual([
      'missing «CHILD_RESULT OP-Y pr=»', 'missing «Co-authored-by: fleet-batch»', 'missing «Run FOCUSED tests only»',
      'missing «do not hand it to background subagents»', 'unfilled {{brief}}',
      'contract: Add one ## CONTRACT section with fenced YAML — the cell has no complete goal-contract@1 on the board',
    ]);
  });

  test('harvest: batch out ⊕ CHILD_RESULT', () => {
    expect(parseBatchOut('noise\n{"plan":{"slots":{"slots":0}},"envelopes":[]}')).toEqual({ slots: 0, envelopes: [] });
    expect(parseBatchOut('not json')).toBeNull();
    expect(parseBatchOut(DEAD_BATCH_OUT)).toEqual({ slots: 0, envelopes: [] });   // a batch that died before writing = nothing ran
    expect(childResultOf('x CHILD_RESULT OP-Y pr=42 head=abcdef123456 expect=green evidence=eln sim run ops/OP-Y --cell OP-Y ok'))
      .toEqual({ id: 'OP-Y', pr: 42, head: 'abcdef123456', world: 'ops', cell: 'OP-Y' });
    expect(childResultOf('CHILD_RESULT LAND-REPAIR-1 pr=none tests=0/0 superseded')).toEqual({ id: 'LAND-REPAIR-1', pr: null, head: null, world: null, cell: null });
    // FLEET-HARVEST-GRAPH-PR — the live 12-04 gcp4 envelope: the graph opened #42746, no CHILD_RESULT line
    const opened = 'graph pr-opened · engine graph · run run-77540ada · graph-run si-run-77540ada · kinds agent 3 · gate 4 · git 2 · judge 2 · pr https://github.com/joosung80/elanous-agent/pull/42746';
    expect(childResultOf(opened)).toBeNull();
    expect(graphOpenedPrOf(opened, { id: 'HAND-PLUGIN-SCOUT', world: 'hands' }, true))
      .toEqual({ id: 'HAND-PLUGIN-SCOUT', pr: 42746, head: null, world: 'hands', cell: 'HAND-PLUGIN-SCOUT' });
    expect(graphOpenedPrOf(opened, { id: 'LAND-REPAIR-9', world: '' }, false)).toEqual({ id: 'LAND-REPAIR-9', pr: 42746, head: null, world: null, cell: null });
    expect(graphOpenedPrOf('incomplete blocked · terminal aborted (failed) · pr https://github.com/o/r/pull/7', { id: 'X', world: 'ops' }, true)).toBeNull();
    expect(graphOpenedPrOf('graph pr-opened · no url', { id: 'X', world: 'ops' }, true)).toBeNull();
  });

  test('autopsy classes', () => {
    expect(classifyEnvelope('blocked · tool budget', policy)).toEqual({ cls: 'tool-budget', action: 'retry', organ: 'CHILD-HARNESS-TOOLCAP-AS-INTERIM' });
    expect(classifyEnvelope('blocked: needs a decision', policy)).toEqual({ cls: 'blocked', action: 'human', organ: null });
    expect(classifyEnvelope('segfault', policy)).toEqual({ cls: 'unclassified', action: 'human', organ: null });
    // FLEET-AUTOPSY-RECARD — the live 12-04 envelope tails (every failed one starts «incomplete blocked»)
    expect(classifyEnvelope('incomplete blocked · terminal aborted (failed) · turns 1 · kinds agent 1 · gate 1 · [llm] 구독 우선', policy).cls).toBe('aborted');
    expect(classifyEnvelope('incomplete blocked · terminal parked (failed) · goal-elaboration needs-human: goal-elaboration-ungrounded-path (attempts: 2)', policy).cls).toBe('ungrounded');
    expect(classifyEnvelope('incomplete blocked · terminal parked (failed) · goal-elaboration needs-human: goal-elaboration-fixed-layer-conflict (attempts: 2)', policy).cls).toBe('goal-conflict');
    expect(classifyEnvelope('incomplete blocked · terminal gate-failed (failed) · kinds agent 8 · gate 5 · gate failed after 3 rework round(s)', policy))
      .toEqual({ cls: 'gate-failed', action: 'human', organ: null });
    expect(classifyEnvelope('incomplete blocked · terminal gate-failed (failed) · kinds agent 6 · gate 4 · blocked-by-baseline', policy).cls).toBe('blocked');
    // FLEET-AUTOPSY-NO-COMMIT — the live 12-04 minih repair tail: the PR branch never moved → retried, not a human card
    expect(classifyEnvelope('incomplete blocked · repair: no commit reached claude-op/compact-chrome-english (run: terminal gate-failed (failed)) · turns 1 · last reply: CHILD_RESULT LAND-REPAIR-42628 pr=none head=f35c96b4cf46 repair: no commit reached claude-op/compact-chrome-english', policy))
      .toEqual({ cls: 'no-commit', action: 'retry', organ: null });
  });

  test('re-card: a carded goal whose failure the current policy retries is routed again (rewritten) · at most recard_per_tick · P0 first', () => {
    const dir = conductorTestDir('fleet-recard-');
    try {
      const row = (id: string, priority: string, summary: string, cls: string, attempts: number) => ({
        id, version: '0.4.5', kind: 'land-repair', world: 'land', priority, title: 't', done: 'd', route: 'goal', why: 'blocked',
        status: 'carded', attempts, at: '2026-12-04T05:00:00.000Z', triedHosts: ['h'], goal: 'old text', brain: 'llm', summary, cls,
      });
      const aborted = 'incomplete blocked · terminal aborted (failed) · turns 1';
      const goals: Record<string, ReturnType<typeof row>> = {};
      for (let i = 0; i < 7; i++) goals[`LAND-REPAIR-${100 + i}`] = row(`LAND-REPAIR-${100 + i}`, 'P1', aborted, 'blocked', 0);
      goals['LAND-REPAIR-200'] = row('LAND-REPAIR-200', 'P0', 'incomplete blocked · terminal parked (failed) · goal-elaboration-ungrounded-path', 'blocked', 0);
      goals['LAND-REPAIR-300'] = row('LAND-REPAIR-300', 'P0', 'incomplete blocked · gate failed after 3 rework round(s)', 'blocked', 0);
      goals['LAND-REPAIR-400'] = row('LAND-REPAIR-400', 'P0', aborted, 'aborted', 2);
      goals['LAND-REPAIR-500'] = row('LAND-REPAIR-500', 'P0', aborted, 'blocked', 3);
      writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals, batches: {}, pregates: {} }));
      const d = { now: new Date('2026-12-04T09:00:00.000Z'), dir, runId: 'r1', policy: { ...policy, autopsy: { ...policy.autopsy, recardPerTick: 6 } }, ports: {} as ConductorPorts };
      const out = nodeRoute(d);
      expect(out.outcome).toBe('goals');
      expect(out.recarded).toEqual(['LAND-REPAIR-200', 'LAND-REPAIR-100', 'LAND-REPAIR-101', 'LAND-REPAIR-102', 'LAND-REPAIR-103', 'LAND-REPAIR-104']);
      const l = readLedger({ dir });
      expect(l.goals['LAND-REPAIR-200']).toMatchObject({ status: 'routed', cls: 'ungrounded', attempts: 1, why: 'recarded: ungrounded' });
      expect(l.goals['LAND-REPAIR-200']!.goal).toBeUndefined();
      expect(l.goals['LAND-REPAIR-105']!.status).toBe('carded');      // past this tick's recard_per_tick (6) — next tick
      expect(l.goals['LAND-REPAIR-300']!.status).toBe('carded');      // still a person's (unclassified → human)
      expect(l.goals['LAND-REPAIR-400']!.status).toBe('carded');      // already carded under this class — retries spent
      expect(l.goals['LAND-REPAIR-500']!.status).toBe('carded');      // attempts used up
      expect(readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map(x => JSON.parse(x).kind)).toEqual(Array(6).fill('recarded'));
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  test('FLEET-WRITE-PER-TICK: P0 first · at most per_tick goals · a hung brain = template · the ledger keeps every goal written', async () => {
    const dir = conductorTestDir('fc-write-');
    try {
      const row = (id: string, priority: string, at: string) => ({ id, version: '0.4.7', kind: 'implement', world: 'ops', priority, title: 'small fix', done: 'd',
        route: 'goal', why: 'w', status: 'routed', attempts: 0, at, triedHosts: [] });
      const goals: Record<string, ReturnType<typeof row>> = {};
      for (let i = 0; i < 12; i++) goals[`OP-P1-${i}`] = row(`OP-P1-${i}`, 'P1', `2026-12-04T05:${String(10 + i)}:00.000Z`);
      goals['OP-P0-A'] = row('OP-P0-A', 'P0', '2026-12-05T00:00:00.000Z');
      writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals, batches: {}, pregates: {} }));
      const fast = { ...policy, write: { ...policy.write, perTick: 3, concurrency: 3, brainTimeoutSec: 0.05 } };
      let calls = 0;
      // brain: the first answers, the second hangs past the bound, the third throws
      const brain = async () => { calls += 1; if (calls === 1) return 'Make the fix true.'; if (calls === 2) return new Promise<string>(() => undefined); throw new Error('402'); };
      const d = { now: new Date('2026-12-06T04:00:00.000Z'), dir, runId: 'r1', policy: fast, ports: { brain } as unknown as ConductorPorts };
      const out = await nodeWrite(d);
      expect(out).toEqual({ outcome: 'ok', written: ['OP-P0-A:llm', 'OP-P1-1:template', 'OP-P1-0:template'], left: 10 });
      const l = readLedger({ dir });
      expect(l.goals['OP-P0-A']!.status).toBe('written');
      expect(l.goals['OP-P1-2']!.status).toBe('routed');               // the next tick's
      expect(Math.ceil(policy.write.perTick / policy.write.concurrency) * policy.write.brainTimeoutSec).toBeLessThan(600);   // the shipped bound fits the write recipe
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  test('FLEET-WRITE-PER-TICK: a timed-out brain turn keeps its slot — in-flight turns never exceed write.concurrency', async () => {
    const dir = conductorTestDir('fc-slot-');
    try {
      const goals: Record<string, unknown> = {};
      for (let i = 0; i < 6; i++) goals[`G-${i}`] = { id: `G-${i}`, version: '0.4.7', kind: 'implement', world: 'ops', priority: 'P0', title: 't', done: 'd',
        route: 'goal', why: 'w', status: 'routed', attempts: 0, at: `2026-12-06T03:0${i}:00.000Z`, triedHosts: [] };
      writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals, batches: {}, pregates: {} }));
      let active = 0; let peak = 0; let started = 0;
      // every turn hangs 150 ms (past the 30 ms bound) and only then settles
      const brain = () => { started += 1; active += 1; peak = Math.max(peak, active); return new Promise<string>(res => setTimeout(() => { active -= 1; res('late'); }, 150)); };
      const d = { now: new Date('2026-12-06T04:00:00.000Z'), dir, runId: 'r1', policy: { ...policy, write: { ...policy.write, perTick: 6, concurrency: 2, brainTimeoutSec: 0.03 } }, ports: { brain } as unknown as ConductorPorts };
      const out = await nodeWrite(d);
      expect(peak).toBe(2);                       // never more than concurrency in flight, timed out or not
      expect(started).toBe(2);                    // both slots stayed held past the bound → the tick stopped
      expect(out).toEqual({ outcome: 'ok', written: ['G-0:template', 'G-1:template'], left: 4, slotsHeld: 2 });
      expect(readLedger({ dir }).goals['G-2']!.status).toBe('routed');
      await new Promise(res => setTimeout(res, 200));
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  test('FLEET-GATE-ROOM: a hot host above shared capacity takes no batch — overflow goes to the cool (spot) host', () => {
    const root = mkdtempSync(join(tmpdir(), 'fc-hot-'));
    try {
      const dir = join(root, 'loop-agents', 'fleet-conductor'); mkdirSync(dir, { recursive: true });
      const goal = (id: string) => ({ id, version: '0.4.7', kind: 'implement', world: 'ops', priority: 'P0', title: 't', done: 'd', route: 'goal', why: 'w',
        status: 'verified', attempts: 0, at: '2026-12-06T03:00:00.000Z', triedHosts: [], goal: `g ${id}` });
      writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { A: goal('A'), B: goal('B') }, batches: {}, pregates: {} }));
      const launches: string[] = [];
      const load: Record<string, number | null> = { 'host-hot': 37 / 32, 'spot-x': 0.02, 'host-unknown': null };
      const ports = { hosts: admittedWorkers(Object.keys(load), load), accountPin: () => ({ account: null, why: 'sim' }),
        launch: (host: string) => { launches.push(host); return { ok: true, detail: 'launched' }; } } as unknown as ConductorPorts;
      const d = { now: new Date('2026-12-06T04:00:00.000Z'), dir, runId: 'r1', policy: { ...policy, placement: { ...policy.placement, batchGoalsUnmeasured: 1 } }, ports };
      nodePlace(d);
      expect(launches).toEqual(['spot-x']); // Missing facts queue too.
      writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { C: goal('C') }, batches: {}, pregates: {} }));
      const allHot = { ...d, ports: { ...ports, hosts: admittedWorkers(['host-hot'], load) } as ConductorPorts };
      expect(nodePlace(allHot)).toMatchObject({ outcome: 'none', why: 'no eligible fleet capacity' });
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test('pregate verdicts ⊕ next host ⊕ evidence line', () => {
    expect(pregateVerdict(0, '{"status":"LIGHT_PASS_NOT_FULL_GATE","head":"abc"}', policy).verdict).toBe('pass');
    expect(pregateVerdict(1, '{"status":"RED","head":"abc","receipt":"/worker/receipt.json","receiptSha256":"deadbeef"}', policy).verdict).toBe('red');
    // PREGATE-INFRA-RED-NOT-REUSED: a RED with no receipt pointer is unmeasured (host fault) → requeue, never a sealed red.
    expect(pregateVerdict(1, '{"status":"RED","head":"abc","reason":"release-worker-failed"}', policy).verdict).toBe('requeue');
    // The gate's own ERROR = it measured nothing (a busy server): asked elsewhere, never an end.
    expect(pregateVerdict(1, '{"status":"ERROR","head":"abc","receipt":"/worker/receipt.json"}', policy).verdict).toBe('requeue');
    expect(pregateVerdict(1, 'something else', policy).verdict).toBe('error');
    expect(pregateVerdict(124, 'killed', policy).verdict).toBe('timeout');
    expect(pregateVerdict(3, 'PREGATE_INFLIGHT_REFUSED', policy).verdict).toBe('requeue');
    expect(nextPregateHost(['g1', 'g2'], ['g1'], {})).toBe('g2');
    expect(nextPregateHost(['g1', 'g2'], [], { g1: 1 })).toBe('g2');
    expect(nextPregateHost(['g1'], ['g1'], {})).toBeNull();
    expect(evidenceDone('old', 'C', 'w', 7, policy)).toBe('old · 완료 증거 명령: eln sim run w/C --cell C (sim 장면 PR #7 · 착지 뒤 유효)');
    // 0387b651c0: a planned command is not a completed PR proof.
    expect(evidenceDone('x eln sim run w/C --cell C', 'C', 'w', 7, policy)).toBe('x eln sim run w/C --cell C · 완료 증거 명령: eln sim run w/C --cell C (sim 장면 PR #7 · 착지 뒤 유효)');
    expect(evidenceDone('x · 완료 증거 명령: eln sim run w/C --cell C (sim 장면 PR #7 · 착지 뒤 유효)', 'C', 'w', 7, policy)).toBeNull();
    expect(evidenceDone('x eln sim run w/C --cell C (sim 장면 PR #6)', 'C', 'w', 7, policy)).toBeNull();
  });
});

describe('fleet scene FLEET-CONDUCTOR-AS-ELAN', () => {
  test('the graph walk meets every done-when line', async () => {
    const root = mkdtempSync(join(tmpdir(), 'fleet-conductor-'));
    try {
      const events: unknown[] = [];
      const ctx = { universeRoot: root, recorder: { step: () => undefined, event: (_k: string, v: unknown) => { events.push(v); } } } as unknown as SimWorldScenarioContext;
      const out = await simWorldScenarios[0]!.run(ctx);
      expect(out).toEqual({ ok: true });
      expect(events.length).toBe(14);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});

describe('fleet scene FLEET-CONDUCTOR-BOARD-LAUNCH', () => {
  test('policy: the host checkout is made from the HQ repo, else a clone — never a fixed absolute path', () => {
    expect(policy.placement.remoteRepo).toBe('~/fleet-repo');
    expect(fleetCheckoutScript(policy)).toContain(`if [ ! -e "$HOME"/'fleet-repo'/.git ]; then`);
    expect(fleetCheckoutScript(policy)).toContain(`worktree add -q --detach "$HOME"/'fleet-repo' origin/main`);
    expect(fleetCheckoutScript(policy)).not.toContain('/Users/');
  });

  test('unreadable board names its error · failed launch moves to the next host · missing checkout is made', async () => {
    const root = mkdtempSync(join(tmpdir(), 'fleet-conductor-bl-'));
    try {
      const events: Array<{ ok: boolean; reason: string }> = [];
      const ctx = { universeRoot: root, recorder: { step: () => undefined, event: (_k: string, v: unknown) => { events.push(v as { ok: boolean; reason: string }); } } } as unknown as SimWorldScenarioContext;
      const out = await boardLaunchScenarios[0]!.run(ctx);
      expect(events.filter(e => !e.ok).map(e => e.reason)).toEqual([]);
      expect(out).toEqual({ ok: true });
      expect(events.length).toBe(10);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});

describe('fleet scene FLEET-YIELD-CAPACITY-MIX', () => {
  test('pure verbs: feature want · mixed batch · room why · capacity ask · merged verdict', () => {
    expect(featureWant({ hostSlots: [6, 6, 6], queuedFeatures: 7 }, policy)).toBe(2);
    expect(mixBatch(['r1', 'r2', 'r3', 'r4', 'r5', 'r6', 'f1'], 6, x => x.startsWith('f'), policy)).toEqual(['r1', 'r2', 'r3', 'r4', 'r5', 'f1']);
    expect(mixBatch(['r1', 'r2'], 6, x => x.startsWith('f'), policy)).toEqual(['r1', 'r2']);
    expect(roomWhy({ hosts: [], busy: [], queued: 0, room: 0 }, policy, new Date('2026-12-04T13:00:00Z'))).toBe('no host for ta-launch in the resource facts · waiting 0 goals');
    expect(capacityAskOf({ deficit: 15, freeHosts: 0, waiting: 44, hostSlots: [6, 6, 6] }, policy, new Date('2026-12-04T13:00:00Z')))
      .toEqual({ extra: 3, why: 'fleet-conductor ta-launch 0 free · 44 goals waiting · lands deficit 15/h', until: '2026-12-04T14:00:00.000Z' });
    expect(capacityAskOf({ deficit: 15, freeHosts: 1, waiting: 44, hostSlots: [6, 6, 6] }, policy, new Date())).toBeNull();
    expect(capacityAskOf({ deficit: 0, freeHosts: 0, waiting: 44, hostSlots: [6, 6, 6] }, policy, new Date())).toBeNull();
    expect(mergeCapacityAsk({ extra: 5 }, { extra: 3, why: 'w', until: 'u' })).toBeNull();
    expect(mergeCapacityAsk({ extra: 1 }, { extra: 3, why: 'w', until: 'u' })).toEqual({ extra: 3, why: 'w', until: 'u' });
    expect(pregateVerdict(3, 'PREGATE_PR_NOT_OPEN pr=42746 state=MERGED', policy).verdict).toBe('merged');
    expect(pregateVerdict(3, 'PREGATE_PR_NOT_OPEN pr=42747 state=CLOSED', policy).verdict).toBe('closed');
  });

  test('the scene meets every done-when line', async () => {
    const root = mkdtempSync(join(tmpdir(), 'fleet-conductor-yield-'));
    try {
      const events: Array<{ ok: boolean; reason: string }> = [];
      const ctx = { universeRoot: root, recorder: { step: () => undefined, event: (_k: string, v: unknown) => { events.push(v as { ok: boolean; reason: string }); } } } as unknown as SimWorldScenarioContext;
      const out = await yieldScenarios[0]!.run(ctx);
      expect(events.filter(e => !e.ok).map(e => e.reason)).toEqual([]);
      expect(out).toEqual({ ok: true });
      expect(events.length).toBe(9);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});

describe('fleet scene FLEET-LOOKAHEAD-BOARDS', () => {
  test('release-line boards · implement goals · field eligibility · target-sized ticks', async () => {
    const root = mkdtempSync(join(tmpdir(), 'fleet-conductor-la-'));
    try {
      const events: Array<{ ok: boolean; reason: string }> = [];
      const ctx = { universeRoot: root, recorder: { step: () => undefined, event: (_k: string, v: unknown) => { events.push(v as { ok: boolean; reason: string }); } } } as unknown as SimWorldScenarioContext;
      const out = await lookaheadScenarios[0]!.run(ctx);
      expect(events.filter(e => !e.ok).map(e => e.reason)).toEqual([]);
      expect(out).toEqual({ ok: true });
      expect(events.length).toBe(6);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});
