import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { BrainDoor, loadBrainDoorPolicy, type DoorFacts, type DoorIo } from '../../../kit/brain-door/index.js';
import type { BrainFact } from '../../../kit/brain-door/ledger.js';
import { accountPinFor, loadFleetConductorPolicy, nodePlace, readLedger, type ConductorDeps, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { missionBrainFor, type MissionBodies, type MissionAsk } from '../../../kit/fleet-conductor/mission-brain.js';
import type { MissionLaunch } from '../../../kit/fleet-conductor/mission-door.js';
import type { SimWorldScenario } from '../types.js';

const id = 'NEW-RUNS-DECIDE-THE-BRAIN';
const H = 3_600_000;
const NOW = Date.parse('2026-12-25T00:09:00Z'), END = Date.parse('2026-12-27T03:46:00Z');
const BODIES: Pick<MissionBodies, 'backends' | 'hqHost' | 'probe'> = { backends: [{ id: 'agy', provider: 'agy' }, { id: 'codex', provider: 'codex' }], hqHost: 'hq', probe: () => null };
const noRelay: MissionBodies['relay'] = () => ({ why: 'no relay in sim' });
type Rows = readonly [provider: string, ok: number, bad: number, hoursAgo: number][];

/** The door over a ledger of finished work. Both plans burn at the same speed, so only the record or the listed order can decide. */
function door(root: string, name: string, rows: Rows, installHoursAgo?: number, codexFull = false): BrainDoor {
  const ledger = join(root, `${name}.jsonl`);
  const facts: BrainFact[] = rows.flatMap(([provider, ok, bad, ago]) => Array.from({ length: ok + bad }, (_, i): BrainFact => ({ event: 'brain-observed', at: new Date(NOW - ago * H).toISOString(),
    by: 'brain-door', host: 'hq', provider, route: provider, consumer: 'sim', fact: 'work', work: 'implement', done: i < ok })));
  writeFileSync(ledger, facts.map(f => JSON.stringify(f)).join('\n') + '\n');
  const row = (provider: string, account: string, usedPercent: number) => ({ provider, account, usedPercent, resetsAt: END, observedAtMs: NOW, status: 'ok' });
  const world: Omit<DoorFacts, 'book'> = { curvePolicy: null, defaultCapPct: 95, caps: {},
    usage: [row('codex', 'default', 100), row('codex', 'team', codexFull ? 100 : 50), row('codex', 'third', 100), row('agy', 'Gemini Models', 3), row('agy', 'Claude and GPT models', 100), row('claude', 'all models', 100), row('grok', 'default', 100), row('zai', 'plan-week', 100)],
    pace: Object.fromEntries(['agy:Gemini Models', 'codex:team'].map(k => [k, { state: 'even' as const, endMs: END, ratio: 0.9 }])),
    ...(installHoursAgo === undefined ? {} : { installedAtMs: NOW - installHoursAgo * H }) };
  const io: DoorIo = { ledgerPath: ledger, now: () => NOW, buildFacts: () => ({ ...world, routerUses: {}, routerRoutes: {} }), gradeSteps: () => [], append: () => {} };
  const d = new BrainDoor(io);
  for (const p of ['agy', 'codex']) d.signin('hq', p, true, 'sim');
  return d;
}
const think = (d: BrainDoor, ask: Partial<MissionAsk> = {}) => missionBrainFor(d, { ...BODIES, relay: noRelay }, { host: 'hq', native: true, relay: false, needs: { work: 'implement', body: 'mission' }, ...ask });
const who = (r: ReturnType<typeof think>): string => 'wait' in r ? `wait: ${r.wait}` : r.payer!;

/** One goal through the conductor's own place step: which plan is asked to do it. */
function placed(root: string, name: string, d: BrainDoor, security4: string, capsule: boolean): string {
  return place(root, name, d, [[name, security4]], capsule)[0]?.payer ?? 'none';
}
/** The batches of one place step over these goals, in their order. */
function place(root: string, name: string, d: BrainDoor, asked: readonly (readonly [id: string, security4: string])[], capsule: boolean): { goals: readonly string[]; payer: string }[] {
  const policy = loadFleetConductorPolicy(), now = new Date(NOW), dir = join(root, name);
  mkdirSync(dir, { recursive: true });
  const goals = asked.map(([id, security4]) => ({ id, title: id, version: 'sim', kind: 'implement', world: 'ops', priority: 'P0', route: 'goal', done: '', why: '', status: 'verified', attempts: 0, at: now.toISOString(), triedHosts: [], goal: 'Edit.',
    contract: { contract: 'goal-contract@1', goal: id, core: [{ id: 'C1', claim: 'it works', security4, proof: { kind: 'sim', ref: 's/X', status: 'new' } }], sim: { device: 'supervisors', status: 'exists' }, edges: [], universe: [] } }) as unknown as GoalRow);
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: Object.fromEntries(goals.map(g => [g.id, g])), batches: {}, pregates: {} }));
  writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'sim-run', paths: { local: { implement: capsule ? 'capsule' : 'mission' }, spot: { implement: 'mission' } }, limited: {} }));
  const never = () => { throw new Error('unexpected port'); };
  const ports: ConductorPorts = {
    boards: never, throughput: never, boardList: never, boardSet: never, brain: never, pregateStart: never, pregatePoll: never, prReady: never, shipToHq: never,
    prView: () => null, mail: () => true, hosts: () => ['hq'], gateway: () => false, readBatch: () => null, readMission: () => ({ status: 'running', id: 'm' }),
    launch: () => ({ ok: true, detail: 'launched' }),
    accountPin: (host, spread) => accountPinFor(false, policy.placement.account, provider => ({ verdict: 'credits', provider, account: null, model: 'fixture/fallback', why: 'sim' }), undefined,
      think(d, { host, capsule: true, needs: { work: 'implement', body: 'capsule', ...(spread?.guarded ? { guarded: true } : {}) } })),
    missionAvailable: () => ({ door: 'native', why: 'sim' }), relayDoor: () => ({ door: 'none', why: 'sim' }),
    missionBrain: (ask, relay) => missionBrainFor(d, { ...BODIES, relay }, ask),
    launchMission: (_h, _b, _t, _l: MissionLaunch) => ({ ok: true, id: 'm' }),
  };
  const deps: ConductorDeps = { now, dir, policy: { ...policy, yield: { ...policy.yield, explorationShare: 0, forcedCapsule: false, missionRelay: false } }, ports, runId: 'sim-run' };
  nodePlace(deps);
  return Object.values(readLedger(deps).batches).map(b => ({ goals: b.goals, payer: b.brain?.payer ?? 'none' }));
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id, title: 'The runs since the newest install decide which brain is better, and a goal that names a security class stays with codex',
  async run(ctx) {
    mkdirSync(ctx.universeRoot, { recursive: true });
    const root = mkdtempSync(join(ctx.universeRoot, 'new-runs-'));
    // 12-25 09:09: a week of old runs says codex, the hour since the install says agy.
    const old: Rows = [['codex', 380, 20, 48], ['agy', 5, 15, 48]], fresh: Rows = [['codex', 4, 8, 0.5], ['agy', 12, 0, 0.5]];
    const now = think(door(root, 'now', [...old, ...fresh], 1));
    assert.equal(who(now), 'agy');
    assert.ok(!('wait' in now));
    assert.match(now.why, /100% of 12 implement runs since the newest install/);
    // The same rows with no install on file are read over the policy's window, as before.
    assert.equal(who(think(door(root, 'no-install', [...old, ...fresh]))), 'codex');
    // Edge: right after an install there are too few runs. The old ones do not decide: the listed order does, and it starts with agy.
    assert.equal(who(think(door(root, 'just-installed', [...old, ['agy', 1, 2, 0.1]], 0.2))), 'agy');
    // Edge: an install older than the window does not bring back runs from before the window.
    assert.equal(who(think(door(root, 'old-install', [['codex', 100, 0, 24 * 9], ['codex', 4, 8, 1], ['agy', 12, 0, 1]], 24 * 20))), 'agy');

    // A goal that names a security class goes to codex, as a mission and as a child harness; a plain or an unknown one goes to agy.
    const d = door(root, 'place', fresh, 1);
    const plans = Object.fromEntries(['none', 'unknown', 'authz', 'secret'].flatMap(s => [false, true].map(capsule => [`${s}-${capsule ? 'capsule' : 'mission'}`, placed(root, `G-${s}-${capsule}`.toUpperCase(), d, s, capsule)])));
    assert.deepEqual(plans, { 'none-mission': 'agy', 'none-capsule': 'agy', 'unknown-mission': 'agy', 'unknown-capsule': 'agy', 'authz-mission': 'codex', 'authz-capsule': 'codex', 'secret-mission': 'codex', 'secret-capsule': 'codex' });
    // Edge: codex is full. The goal waits and says why; it does not slip to agy.
    const guarded = { needs: { work: 'implement', body: 'mission', guarded: true } } as const;
    assert.match(who(think(door(root, 'codex-full', fresh, 1, true), guarded)), /^wait: .*gemini is never used for work that names a security class/);
    // Edge: that wait is the goal's own. The plain mission behind it starts on the same server in the same step.
    const behind = place(root, 'behind', door(root, 'codex-full-place', fresh, 1, true), [['G-1-AUTHZ', 'authz'], ['G-2-PLAIN', 'none']], false);
    assert.deepEqual(behind.map(b => [b.goals, b.payer]), [[['G-2-PLAIN'], 'agy']]);
    // Edge: GLM is no way round either.
    assert.ok(loadBrainDoorPolicy().policy!.fit!.families.glm!.never.includes('guarded'));
    ctx.recorder.event('new-runs-decide-the-brain', { plans, why: now.why });
    return { ok: true };
  },
}];
