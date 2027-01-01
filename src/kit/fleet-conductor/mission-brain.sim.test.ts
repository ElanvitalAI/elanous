// SIM — FLEET-MISSION-BRAIN-BY-PACE: a fleet mission's brain is the brain door's answer over the SHIPPED policies, never a vendor default.
// Scenes: agy first · codex over pace after the others, on the slower account, never `default` · agy not on the host → HQ relay agy
// (within its quota) before another vendor · all at cap → the goal waits with the reasons · a resumed mission keeps its brain ·
// an explicit agent is respected · the brain that really ran goes back to the door.
import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { RELAY_OFF } from '../../llm/brain-relay/policy.js';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { recordBrainObservation } from '../../resource-ledger/resource-ledger.js';
import { fleetBrainRequest } from '../brain-supply/fleet.js';
import { brainReceiptFor, loadSupplyContract } from '../brain-supply/index.js';
import { resolveBrain, seedBrainEnv } from '../brain-supply/live.js';
import { runFleetBatch, withBrainReceipt } from '../../worker/fleet-batch.js';
import { host as batchHost, POLICY as BATCH_POLICY } from '../../worker/fixtures/fleet-batch-policy.js';
import { loadBodyLoginPolicy } from '../body-login/index.js';
import { BrainDoor, type DoorFacts, type DoorIo } from '../brain-door/index.js';
import { accountPinFor, liveDeps, loadFleetConductorPolicy, nodeHarvest, nodePlace, readLedger, type ConductorPorts, type GoalRow } from './graph-nodes.js';
import { vendorSignedIn } from '../brain-door/capsule-ready.js';
import { keyLeaseVerdict, missionAgentProbe, missionAgentVerdict, missionBrainFor, nextRelayBrain, type MissionBodies } from './mission-brain.js';
import type { MissionLaunch } from './mission-door.js';

const policy = loadFleetConductorPolicy();
const NOW = Date.parse('2026-12-22T01:30:00Z');
const END = Date.parse('2026-12-26T21:58:00Z');
type Use = { /** the account policy lets the first codex account work */ first?: boolean; codex?: [number, number]; agy?: number; claude?: number; grok?: number; ratio?: Record<string, number> };
const facts = (u: Use): Omit<DoorFacts, 'book'> => {
  const ratio: Record<string, number> = { 'codex:team': 1.5, 'codex:third': 1.6, 'agy:Gemini Models': 0.4, 'claude:all models': 0.9, 'grok:default': 1.2, ...u.ratio };
  const [team, third] = u.codex ?? [47, 51];
  const row = (provider: string, account: string, usedPercent: number) => ({ provider, account, usedPercent, resetsAt: END, observedAtMs: NOW, status: 'ok' });
  return {
    veto: c => c.accounts.includes('default') && !u.first ? 'openai-codex:default skip' : null,
    curvePolicy: null, defaultCapPct: 95, caps: { 'codex:default': 100, 'codex:team': 100, 'codex:third': 100, 'grok:default': 80 },
    usage: [row('codex', 'default', 5), row('codex', 'team', team), row('codex', 'third', third), row('agy', 'Gemini Models', u.agy ?? 8), row('agy', 'Claude and GPT models', 100),
      row('claude', 'all models', u.claude ?? 37), row('grok', 'default', u.grok ?? 46)],
    pace: Object.fromEntries(Object.entries(ratio).map(([k, r]) => [k, { state: r > 1.15 ? 'hot' as const : 'even' as const, endMs: END, ratio: r }])),
  };
};
const ALL_OUT: Use = { codex: [100, 100], agy: 96, claude: 96, grok: 80 };
const rig = (root: string, u: Use): BrainDoor => {
  const ledger = join(root, 'door.jsonl');
  const io: DoorIo = { ledgerPath: ledger, now: () => NOW, buildFacts: () => ({ ...facts(u), routerUses: {}, routerRoutes: {} }), gradeSteps: () => [], append: f => { recordBrainObservation(f, ledger); } };
  const door = new BrainDoor(io);
  for (const p of ['agy', 'claude']) door.signin('hq', p, true, 'sim');
  // A codex account counts only where its own sign-in was read (CODEX-BRAIN-NEEDS-HOST-LOGIN).
  for (const h of ['hq', 'hand-a', 'cheap', 'paid']) for (const account of ['default', 'team', 'third']) door.signin(h, 'codex', true, 'sim', account);
  if (u.first) { // the ops value that names it, after the servers have the build
    const shipped = door.policy(), p = shipped.policy!, implement = p.roles.implement!;
    door.policy = () => ({ ...shipped, policy: { ...p, roles: { ...p.roles, implement: { ...implement, order: implement.order!.flatMap(id => id === 'terra-team' ? ['terra-default', id] : [id]) } } } });
  }
  return door;
};
const READY: MissionBodies['probe'] = () => null;
const missing = (...agents: string[]): MissionBodies['probe'] => (host, a) => agents.includes(a) ? `binary not installed on ${host}` : null;
const BACKENDS = [{ id: 'agy', provider: 'agy' }, { id: 'codex', provider: 'codex' }, { id: 'claude', provider: 'claude' }];

const HEAD = 'a'.repeat(40);
type O = { use?: Use; /** finished work the ledger already holds, oldest first */ history?: { provider: string; route: string; ok: boolean; cause?: string }[]; probe?: MissionBodies['probe']; prior?: { agent?: string }; goals?: Partial<GoalRow>[]; relay?: boolean; hqRelay?: boolean; relayRunning?: number; keep?: boolean; /** how the kept mission ends */ end?: { summary: string; agent: string }; /** capsules, not missions · the relay's answer to one */ hosts?: { id: string; market: 'local' | 'spot' | 'fixed'; free: number }[]; capsule?: MissionBodies['relay'] };
function place(o: O = {}) {
  const root = mkdtempSync(join(tmpdir(), 'mission-brain-'));
  const dir = join(root, 'fleet', 'conductor');
  try {
    mkdirSync(dir, { recursive: true });
    const door = rig(root, o.use ?? {});
    for (const [i, h] of (o.history ?? []).entries()) door.worked({ host: `s${i}`, candidate: { id: h.route, provider: h.provider }, work: 'implement', result: h.ok ? { ok: true } : { ok: false, error: 'no result' }, ...(h.ok ? {} : { cause: h.cause ?? 'no-answer' }), consumer: 'sim' });
    const now = new Date(NOW), at = now.toISOString();
    const goals = (o.goals ?? [{}]).map((g, i): GoalRow => ({ id: `G-${i}`, title: `G-${i}`, version: 'sim', kind: 'implement', world: 'ops', priority: 'P0', route: 'goal',
      done: '', why: '', status: 'verified', attempts: 0, at, triedHosts: [], goal: 'Edit.', ...g }));
    const running = Object.fromEntries(Array.from({ length: o.relayRunning ?? 0 }, (_, i) => [`r${i}`, { id: `r${i}`, host: `spot-${i}`, goals: [], at, state: 'placed',
      account: null, executionPath: 'mission', missionDoor: 'relay', hostClass: 'spot' }]));
    const batches = o.prior ? { old: { id: 'old', host: 'gone', goals: ['G-0'], at, state: 'lost', account: null, executionPath: 'mission', missionDoor: 'native', hostClass: 'local',
      ...(o.prior.agent ? { brain: { route: o.prior.agent, payer: 'any' } } : {}) } } : running;
    if (o.prior) Object.assign(goals[0]!, { why: 'infra_interrupted', batch: 'old' });
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: Object.fromEntries(goals.map(g => [g.id, g])), batches, pregates: {} }));
    writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'sim-run', paths: { local: { implement: o.capsule ? 'capsule' : 'mission' }, spot: {} }, limited: {} }));
    const launched: MissionLaunch[] = [];
    const on: string[] = [];
    const reports: unknown[] = [], worked: unknown[] = [];
    const capsules: { env: Record<string, string>; brains?: readonly string[] }[] = [];
    let mission: ReturnType<NonNullable<ConductorPorts['readMission']>> = { status: 'running', id: 'sim-mission' };
    const never = () => { throw new Error('unexpected port'); };
    const ports: ConductorPorts = {
      boards: never, throughput: never, boardList: never, boardSet: never, brain: never, readBatch: never, pregateStart: never, pregatePoll: never,
      prView: pr => o.end ? { state: 'OPEN', head: HEAD, isDraft: true, number: pr } as never : null, prReady: never, mail: () => true, hosts: () => (o.hosts ?? [{ id: 'hand-a' }]).map(h => h.id),
      ...(o.hosts ? { market: (h: string) => o.hosts!.find(x => x.id === h)!.market, resourceRoom: (h: string, busy: number) => { const cap = o.hosts!.find(x => x.id === h)!.free; return { cap, left: Math.max(0, cap - busy), slots: cap, why: 'sim' }; } } : {}),
      launch: (_h, _b, batchGoals, env) => { capsules.push({ env, brains: batchGoals[0]!.brains }); return { ok: true, detail: 'launched' }; },
      accountPin: (host, spread) => accountPinFor(false, policy.placement.account, provider => ({ verdict: 'credits', provider, account: null, model: 'fixture/fallback', why: 'sim' }), undefined,
        missionBrainFor(door, { backends: BACKENDS, hqHost: 'hq', probe: o.probe ?? READY, relay: o.capsule! }, { host, native: true, relay: true, capsule: true, needs: { work: 'implement', body: 'capsule' }, ...(spread?.inBody ? { inBody: spread.inBody } : {}) })),
      relaySeats: () => ({ errors: [], policy: { ...RELAY_OFF, enabled: true, order: BACKENDS.map(b => b.id), backends: Object.fromEntries(BACKENDS.map(b => [b.id, { ...b, route: b.id, payer: b.provider, enabled: true, maxSessions: 32 }])) } }),
      missionAvailable: () => o.relay ? { door: 'relay', why: 'sim' } : { door: 'native', why: 'sim' },
      relayDoor: () => o.relay || o.hqRelay ? { door: 'relay', why: 'sim' } : { door: 'none', why: 'HQ relay is not serving' },
      prepareRelayMission: () => ({ ok: true, url: 'http://relay.example' }),
      missionBrain: (ask, relay) => missionBrainFor(door, { backends: BACKENDS, hqHost: 'hq', probe: o.probe ?? READY, relay }, ask),
      brainReport: (host, brain, result) => { reports.push({ host, ...brain, ...result }); },
      brainWorked: (_host, brain, result) => { worked.push([brain.route, brain.payer, result.ok]); },
      readMission: () => mission,
      launchMission: (h, _b, _g, launch) => { launched.push(launch); on.push(h); return { ok: true, id: 'sim-mission' }; },
    };
    const d = { now, dir, policy: { ...policy, yield: { ...policy.yield, explorationShare: 0, capsuleShare: 0, forcedCapsule: !!o.capsule } }, ports, runId: 'sim-run' }; // fixture disables capsule allocation for deterministic placement
    const result = nodePlace(d);
    const ledger = readLedger(d);
    const events = readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
    const batch = Object.values(ledger.batches).find(b => b.id.startsWith('fc-'));
    let ran: string | undefined;
    if (o.keep) {
      mission = o.end ? { status: 'done', id: 'sim-mission', ...o.end } : { status: 'done', id: 'sim-mission', summary: 'done', agent: 'claude', tried: [{ body: 'agy', class: 'auth', why: 'x', output: false }, { body: 'claude', class: 'ok', why: 'x' }] };
      nodeHarvest(d);
      ran = readLedger(d).batches[batch!.id]!.brainRan;
    }
    return { result, launched, on, capsules, ledger, events, batch, reports, worked, ran };
  } finally { rmSync(root, { recursive: true, force: true }); }
}

test('an unseeded requested base does not silently start a mission from main', () => {
  for (const relay of [false, true]) {
    const r = place({ relay, goals: [{ base: 'feature/only-there' }] });
    expect(r.launched).toEqual([]);
    expect(r.ledger.goals['G-0']!.status).toBe('verified');
    expect(r.events).toContainEqual(expect.objectContaining({ kind: 'asked-base-wait', base: 'feature/only-there' }));
  }
});

test('agy (hydrogen) first · the batch and the event carry the brain, its pace and every skip', () => {
  const r = place();
  expect(r.launched).toEqual([{ agent: 'agy' }]);
  expect(r.batch).toMatchObject({ brain: { route: 'agy', payer: 'agy', model: 'gemini-4-hydrogen-medium' }, brainPace: 0.4, brainWhy: expect.stringContaining('gemini-acp-medium') });
  expect(r.events.find(e => e.kind === 'placed')).toMatchObject({ brain: r.batch!.brain, brainWhy: r.batch!.brainWhy, brainPace: 0.4 });
});

test('agy at its cap → Claude · both gone → codex on the slower account, never `default`, before the faster burning one', () => {
  expect(place({ use: { agy: 96 } }).launched).toEqual([{ agent: 'claude' }]);
  const r = place({ use: { grok: 80 }, probe: missing('agy', 'claude') });
  expect(r.launched).toEqual([{ agent: 'codex', account: 'team' }]);
  expect(r.batch).toMatchObject({ account: 'team', brainWhy: expect.stringContaining('claude-acp: binary not installed') });
  // over pace goes behind a vendor that is not, although the policy lists codex before grok
  expect(place({ use: { ratio: { 'grok:default': 0.8 } }, probe: missing('agy', 'claude') }).launched).toEqual([{ agent: 'grok' }]);
});

test('agy missing on the host → HQ relay agy before any other vendor · the relay quota and door are respected', () => {
  const r = place({ probe: missing('agy'), hqRelay: true });
  expect(r.launched).toEqual([{ agent: 'acp-hq-relay', relayUrl: 'http://relay.example', backend: 'agy' }]);
  expect(r.batch).toMatchObject({ missionDoor: 'relay', ship: true, account: null, brain: { route: 'agy' }, brainWhy: expect.stringContaining('binary not installed on hand-a') });
  const max = policy.yield.relayMissionsMax;
  const full = place({ probe: missing('agy'), hqRelay: true, relayRunning: max });
  expect(full.launched).toEqual([{ agent: 'claude' }]);
  expect(full.batch!.brainWhy).toContain(`quota ${max}/${max}`);
  expect(place({ probe: missing('agy') }).batch!.brainWhy).toContain('HQ relay is not serving');
});

test('the first codex account works only through the HQ relay — never on a login of the host, whichever host asks', () => {
  const FIRST: Use = { first: true, agy: 96, claude: 96, ratio: { 'codex:default': 0.1 } };
  const codexByRelay = [{ agent: 'acp-hq-relay', relayUrl: 'http://relay.example', backend: 'codex' }];
  // a host with codex logins of its own (team · third, both over pace): the relay, not its own login
  const own = place({ use: FIRST, hqRelay: true });
  expect(own.launched).toEqual(codexByRelay);
  expect(own.batch).toMatchObject({ missionDoor: 'relay', account: null, brain: { payer: 'codex' }, brainWhy: expect.stringContaining('hq-relay/terra-default (codex:default') });
  // a host without a login takes it the same way
  expect(place({ use: FIRST, relay: true }).launched).toEqual(codexByRelay);
  // no relay → the host's named accounts, and the reason is said; with those full too the goal waits
  const shut = place({ use: FIRST });
  expect(shut.launched).toEqual([{ agent: 'grok' }]);
  expect(shut.batch!.brainWhy).toContain('HQ relay is not serving');
  expect(place({ use: { ...ALL_OUT, first: true, ratio: { 'codex:default': 0.1 } } }).launched).toEqual([]);
  // closed by the account policy → the relay is not asked for it
  expect(place({ use: { ...FIRST, first: false }, hqRelay: true }).launched).toEqual([{ agent: 'grok' }]);
  // asked without a relay door at all (a mission that picks its next body on its own host): never offered
  const root = mkdtempSync(join(tmpdir(), 'first-account-'));
  try {
    const door = rig(root, { ...ALL_OUT, first: true });
    const alone = door.ask({ role: 'implement', host: 'hand-a', quiet: true });
    expect(alone).toMatchObject({ skipped: expect.arrayContaining([{ id: 'terra-default', why: 'thinks only through the HQ relay (its login stays on HQ)' }]) });
    expect(nextRelayBrain([{ id: 'agy', why: 'saturated' }], door, BACKENDS, 'hq')).toMatchObject({ id: 'codex' });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('MUTANT GUARD: every payer at its cap → no launch, the goal waits with the named reasons (a codex default turns this RED)', () => {
  const r = place({ use: ALL_OUT });
  expect(r.launched).toEqual([]);
  expect(r.result).toMatchObject({ outcome: 'none', why: expect.stringContaining('codex:team 100% used') });
  expect(r.ledger.goals['G-0']).toMatchObject({ status: 'verified', brainWait: { host: 'hand-a', why: expect.stringContaining('agy:Gemini Models 96% used') } });
  expect(r.events.some(e => e.kind === 'mission-brain-wait' && e.cell === 'G-0')).toBe(true);
});

test('a goal that names its agent is launched on it even while the others wait · a named codex runs on a named login', () => {
  const r = place({ use: ALL_OUT, goals: [{}, { missionAgent: 'subagent' }] });
  expect(r.launched).toEqual([{ agent: 'subagent' }]);
  expect(r.batch).toMatchObject({ goals: ['G-1'], brainWhy: 'named by the goal' });
  expect(place({ goals: [{ missionAgent: 'codex' }] }).launched).toEqual([{ agent: 'codex', account: 'team' }]);
  const spent = place({ use: { codex: [100, 100] }, goals: [{ missionAgent: 'codex' }] });
  expect(spent.launched).toEqual([]);
  expect(spent.ledger.goals['G-0']!.brainWait!.why).toContain('named codex');
  // On a repair the name is an Elan's wish: when that brain cannot start, another allowed one takes it.
  const wish = place({ use: { codex: [100, 100] }, goals: [{ missionAgent: 'codex', kind: 'land-repair' }] });
  expect(wish.launched).toEqual([{ agent: 'agy' }]);
  expect(place({ use: ALL_OUT, goals: [{ missionAgent: 'codex', kind: 'land-repair' }] }).launched).toEqual([]);
});

test('a resumed mission keeps its brain · waits when that brain has no room · others behind it still go', () => {
  expect(place({ prior: { agent: 'grok' } }).launched).toEqual([{ agent: 'grok' }]);
  expect(place({ prior: {} }).launched).toEqual([{ agent: 'codex', account: 'team' }]);   // a batch from before the record ran on codex
  const r = place({ use: { codex: [100, 100] }, prior: { agent: 'codex' }, goals: [{}, {}] });
  expect(r.launched).toEqual([{ agent: 'agy' }]);
  expect(r.batch!.goals).toEqual(['G-1']);
  expect(r.ledger.goals['G-0']!.brainWait!.why).toContain('resumed on codex');
});

test('a relay-only host takes the same order · all at cap → waits', () => {
  expect(place({ relay: true }).launched).toEqual([{ agent: 'acp-hq-relay', relayUrl: 'http://relay.example', backend: 'agy' }]);
  expect(place({ relay: true, use: { agy: 96 } }).launched).toMatchObject([{ backend: 'claude' }]);
  expect(place({ relay: true, use: ALL_OUT }).launched).toEqual([]);
});

test('BRAIN-SUCCESS-IS-A-RESULT: a mission through the HQ relay counts for the brain HQ picked, and only a PR is a success', () => {
  const relay = (summary: string) => place({ relay: true, use: { agy: 96 }, keep: true, end: { summary, agent: 'acp-hq-relay' } });
  expect(relay(`https://github.com/acme/widget/pull/7 · ${HEAD}`).worked).toEqual([['mission:claude', 'claude', true]]);
  const nothing = relay('The tests pass on main. Nothing to change.');
  expect(nothing.worked).toEqual([['mission:claude', 'claude', false]]);
  expect(nothing.reports).toEqual([]);   // no hold and no sign-in is learned from a turn HQ thought
  expect(place({ keep: true }).worked).toEqual([['mission:claude', 'claude', false]]);   // the same rule on a login of the host
});

test('the brain that really ran is recorded and its success goes back to the door', () => {
  const r = place({ keep: true });
  expect(r.ran).toBe('claude');
  expect(r.reports).toEqual([{ host: 'hand-a', route: 'mission:claude', payer: 'claude', ok: true }]);
});

const noRelay: MissionBodies['relay'] = () => ({ why: 'no usable brain-relay token for this host' });
test('a capsule asks the same door: agy on the host itself · its order is the worker ladder · the record says who and why', () => {
  const r = place({ capsule: noRelay });
  expect(r.capsules).toEqual([{ env: { ELANOUS_CAPSULE_PROD_DISPATCH: '1', ELANOUS_CAPSULE_RELAY: '1', ELANOUS_PAID_FALLBACK: '0', ELANOUS_LLM_MODEL: 'agy:gemini-4-hydrogen-medium' }, brains: ['gemini-acp-medium', 'claude-acp', 'glm', 'grok'] }]);
  expect(r.batch).toMatchObject({ executionPath: 'capsule', account: null, brain: { route: 'gemini-acp-medium', payer: 'agy' }, brainPace: 0.4 });
  expect(r.events.find(e => e.kind === 'placed')).toMatchObject({ brain: r.batch!.brain, brainPace: 0.4 });
  expect(r.batch!.brainWhy).toMatch(/ranked after: .*terra-(?:team|third) \(hot, pace 1\.[56]\)/); // codex was a candidate, and why it came later
});

test('a capsule: agy not signed in there → HQ relay agy · no relay token either → Claude there · GLM only where its key is leased', () => {
  const relayed = place({ capsule: () => ({ url: 'http://relay.example' }), probe: missing('agy') });
  expect(relayed.capsules[0]!.env).toMatchObject({ ELANOUS_PAID_FALLBACK: '0', ELANOUS_LLM_MODEL: 'hq:agy', ELANOUS_BRAIN_RELAY_URL: 'http://relay.example' });
  expect(relayed.batch!.brain).toMatchObject({ payer: 'agy', relay: true });
  expect(place({ capsule: noRelay, probe: missing('agy') }).capsules[0]!.env).toEqual({ ELANOUS_CAPSULE_PROD_DISPATCH: '1', ELANOUS_CAPSULE_RELAY: '1', ELANOUS_PAID_FALLBACK: '0', ELANOUS_LLM_MODEL: 'claude:opus' });
  expect(place({ capsule: noRelay, probe: missing('agy', 'claude') }).batch!.brain).toMatchObject({ route: 'glm', payer: 'zai' });
  const noKey = place({ capsule: noRelay, use: { grok: 80 }, probe: missing('agy', 'claude', 'zai') });
  expect(noKey.capsules).toEqual([{ env: { ELANOUS_CAPSULE_PROD_DISPATCH: '1', ELANOUS_CAPSULE_RELAY: '1', ELANOUS_CODEX_ACCOUNT: 'team', ELANOUS_PAID_FALLBACK: '0', ELANOUS_LLM_PROVIDER: 'openai-codex', ELANOUS_LLM_MODEL: 'gpt-6.1-terra' }, brains: ['terra-team'] }]);
  expect(noKey.batch).toMatchObject({ account: 'team', brainWhy: expect.stringContaining('glm: binary not installed') });
});

test('a capsule with no brain left waits with the reasons — never codex by default', () => {
  const r = place({ capsule: noRelay, use: ALL_OUT, probe: missing('zai') });
  expect([r.capsules, r.batch]).toEqual([[], undefined]);
  expect(r.ledger.goals['G-0']).toMatchObject({ status: 'verified', brainWait: { host: 'hand-a', why: expect.stringContaining('terra-team: codex:team 100% used') } });
  expect(r.events.find(e => e.kind === 'capsule-brain-wait')).toMatchObject({ cells: ['G-0'] });
});

test('the worker walks the order HQ sent, not a draw of its own — failover and receipt in a real batch', async () => {
  const contract = loadSupplyContract();
  const goal = { id: 'G-0', goal: 'Edit.', brains: ['gemini-acp-medium', 'glm'] };
  const req = fleetBrainRequest(goal, undefined, contract, () => ({ terra: 1 }));
  expect(req).toEqual({ shape: 'code', tierLadder: goal.brains });
  expect(fleetBrainRequest({ ...goal, deliverable: 'document' }, undefined, contract, () => ({ terra: 1 }))).toEqual({ shape: 'document', tierLadder: goal.brains });
  expect(fleetBrainRequest({ ...goal, brain: 'grok' }, undefined, contract)).toEqual({ shape: 'code', brain: 'grok' });
  const res = await brainReceiptFor(
    { ...req, who: 'sim', what: 'G-0', how_many: 1 },
    contract,
    {
      resolve: name => resolveBrain(name),
      seed: seedBrainEnv,
      now: () => NOW,
      ping: async b => b.name === 'glm' ? { ok: true, toolCalls: 1 } : { ok: false, toolCalls: 0, reason: 'quota' },
    },
    null,
  );
  expect(res.ok).toBe(true);
  if (!res.ok) return;
  expect(res.receipt.brain.name).toBe('glm');
  expect(res.receipt.attempts.map(a => [a.brain, a.ok])).toEqual([['gemini-acp-medium', false], ['glm', true]]);
  const batch = await runFleetBatch({
    goals: [withBrainReceipt(goal, res.receipt)],
    kind: 'child-harness',
    host: batchHost(16),
    policy: BATCH_POLICY,
    fleet: {
      spawn: async () => ({ ok: true, workerId: 'w-1', driver: 'sim', selection: null }),
      collect: async () => ({ workerId: 'w-1', final: true, state: 'done', result: { ok: true, summary: 'ok' }, tail: null, cleanup: null }),
      stop: async () => ({ ok: true, detail: 'stopped' }),
    },
  });
  const [envelope] = JSON.parse(JSON.stringify(batch)).envelopes;
  expect(envelope.state).toBe('done');
  expect(envelope.brainReceipt).toBe(res.receipt.id);
  expect(envelope.selectedBrain.name).toBe('glm');
  expect(envelope.brainAttempts.map((a: { brain: string; ok: boolean }) => [a.brain, a.ok])).toEqual([['gemini-acp-medium', false], ['glm', true]]);
});

test('a key plan is ready only where the owner has a live lease of it', () => {
  const lease = { id: 'zai', target: 'hand-a', targetType: 'host' as const, issuedAt: '2026-12-22T00:00:00Z', expiresAt: '2026-12-22T12:00:00Z' };
  expect(keyLeaseVerdict('hand-a', 'zai', [lease], NOW)).toBeNull();
  for (const rows of [[], [{ ...lease, target: 'hand-b' }], [{ ...lease, expiresAt: '2026-12-22T01:00:00Z' }], [lease, { ...lease, issuedAt: '2026-12-22T01:00:00Z', revokedAt: '2026-12-22T01:10:00Z' }]])
    expect(keyLeaseVerdict('hand-a', 'zai', rows, NOW)).toBe('no live zai key lease on hand-a');
});

test('the host probe: ready · signed out · no binary · no mission door · no answer', () => {
  const root = mkdtempSync(join(tmpdir(), 'mission-probe-'));
  try {
    const bin = join(root, 'bin');
    mkdirSync(bin);
    const put = (name: string, body: string) => { writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`); chmodSync(join(bin, name), 0o755); };
    const spec = { ...loadBodyLoginPolicy().bodies.agy, binCandidates: [], tokenFile: undefined };
    const ask = (agent = 'agy') => {
      const r = spawnSync('/bin/sh', ['-c', missionAgentProbe(agent, spec, `export PATH="${bin}:/usr/bin:/bin"`)], { encoding: 'utf8', env: { HOME: root } });
      return missionAgentVerdict('hand-a', r.status === 0 ? r.stdout : null);
    };
    put('eln', 'echo \'{"flags":["--agent codex|claude|agy|grok"]}\'');
    expect(ask()).toBe('binary not installed on hand-a');
    put('agy', 'echo "Please sign in"; exit 1');
    expect(ask()).toBe('not signed in on hand-a');
    put('agy', 'echo "Gemini Models Weekly Limit Remaining 92%"');
    expect(ask()).toBeNull();
    put('eln', 'echo \'{"flags":["--agent codex|claude"]}\'');
    expect(ask()).toBe('eln mission has no such agent on hand-a');
    expect(missionAgentVerdict('hand-a', null)).toBe('readiness probe did not answer on hand-a');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('the worker asks the agy CLI itself when detection cannot tell: signed in = ready, signed out or silent = not', () => {
  const root = mkdtempSync(join(tmpdir(), 'agy-login-'));
  try {
    const bin = join(root, '.local', 'bin'); mkdirSync(bin, { recursive: true });
    const run = (script: string) => { const r = spawnSync('/bin/sh', ['-c', script], { encoding: 'utf8', env: { HOME: root, PATH: '/usr/bin:/bin', SSH_CONNECTION: 'x' } }); return r.status === 0 ? r.stdout : null; };
    const agy = (body: string) => { writeFileSync(join(bin, 'agy'), `#!/bin/sh\n${body}\n`); chmodSync(join(bin, 'agy'), 0o755); return vendorSignedIn('agy', null, run); };
    const answers = 'echo "Gemini Models Weekly Limit Remaining 84%"';
    expect(agy(answers)).toBe(false);                             // no login file: the CLI is not even asked
    const file = join(root, loadBodyLoginPolicy().bodies.agy.tokenFile!.slice(2)); mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, 'x');
    expect(agy('[ -z "$SSH_CONNECTION" ] && echo "Gemini Models Weekly Limit Remaining 84%"')).toBe(true);
    expect(agy('echo "not signed in" >&2; exit 1')).toBe(false);
    expect(vendorSignedIn('agy', null, () => null)).toBe(false);
    // what detection knows is not asked again
    expect([true, false].map(known => vendorSignedIn('claude', known, () => { throw Error('asked'); }))).toEqual([true, false]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('live ports: the door is wired · the relay command carries the backend · the codex command carries the account', () => {
  const root = mkdtempSync(join(tmpdir(), 'mission-brain-live-'));
  try {
    const log = join(root, 'remote.log');
    for (const f of ['ssh', 'scp']) { writeFileSync(join(root, f), `#!/bin/sh\necho "$*" >> '${log}'\ncat >> '${log}'\n`); chmodSync(join(root, f), 0o755); }   // the start script comes on stdin
    const { ports } = liveDeps({ input: { vars: { seatState: root, stateRoot: root } } } as never,
      { policy: { ...policy, placement: { ...policy.placement, sshArgv: [join(root, 'ssh')], scpArgv: [join(root, 'scp')] } } });
    expect(ports.missionBrain).toBeFunction();
    expect(ports.launchMission!('hand-a', 'm-1', 'run', { agent: 'acp-hq-relay', relayUrl: 'http://relay.example', backend: 'agy' }, null)).toEqual({ ok: true });
    expect(readFileSync(log, 'utf8')).toMatch(/ELANOUS_LLM_MODEL=.*hq:agy.*eln mission run --agent/);
    expect(ports.launchMission!('hand-a', 'm-2', 'run', { agent: 'codex', account: 'team' }, null)).toEqual({ ok: true });
    expect(readFileSync(log, 'utf8')).toMatch(/ELANOUS_CODEX_ACCOUNT=.*team.*eln mission run --agent/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('the worker answers for the exact route of a capsule: no live login there → the next brain · no answer = the older check decides', () => {
  const ask = (ready: MissionBodies['ready'], probe = READY) => {
    const root = mkdtempSync(join(tmpdir(), 'capsule-ready-'));
    try {
      const r = missionBrainFor(rig(root, {}), { backends: [], hqHost: 'hq', probe, relay: noRelay, ready }, { host: 'hand-a', native: true, relay: false, capsule: true });
      return 'wait' in r ? r.wait : r.route;
    } finally { rmSync(root, { recursive: true, force: true }); }
  };
  expect(ask((_h, c) => c.id === 'gemini-acp-medium' ? 'no live login' : null)).toBe('claude-acp');
  expect(ask(() => undefined, missing('agy'))).toBe('claude-acp');
  expect(ask(() => 'no live login')).toContain('no live login');
});

// FLEET-HOST-BY-BRAIN-ROOM — 12-22 13:03: hosts were ordered by cost alone; the one whose only brain was codex at 1.52 × its pace took 8.
const TWO: NonNullable<O['hosts']> = [{ id: 'cheap', market: 'local', free: 2 }, { id: 'paid', market: 'fixed', free: 2 }];
const noAgyOn = (bad: string): MissionBodies['probe'] => (host, a) => host === bad && a !== 'codex' ? `not signed in on ${host}` : null;
test('a host whose brain has room goes before a cheaper host whose only brain is over pace · the event says why', () => {
  const r = place({ hosts: TWO, probe: noAgyOn('cheap'), goals: [{}, {}] });
  expect(r.on).toEqual(['paid', 'paid']);
  expect(r.launched).toEqual([{ agent: 'agy' }, { agent: 'agy' }]);
  expect(r.events.find(e => e.kind === 'host-by-brain-room')).toMatchObject({ host: 'paid', instead: 'cheap', rooms: { cheap: 1, paid: 0 } });
});
test('the same room everywhere → cost decides as before · a full host overflows to the over-pace one, nothing is held back', () => {
  const same = place({ hosts: TWO, goals: [{}, {}] });
  expect(same.on).toEqual(['cheap', 'cheap']);
  expect(same.events.some(e => e.kind === 'host-by-brain-room')).toBe(false);
  expect(place({ hosts: TWO, probe: noAgyOn('cheap'), goals: [{}, {}, {}] }).on).toEqual(['paid', 'paid', 'cheap']);
});
test('a full relay brain: the brain door names the next one by its own rules — codex only through an allowed account with room, never one at its cap', () => {
  const next = (use: Use, tried: string[]) => {
    const root = mkdtempSync(join(tmpdir(), 'relay-next-'));
    try { return nextRelayBrain(tried.map(id => ({ id, why: 'saturated' })), rig(root, use), BACKENDS, 'hq'); } finally { rmSync(root, { recursive: true, force: true }); }
  };
  expect(next({}, ['agy'])).toMatchObject({ id: 'claude', why: expect.stringContaining('claude') });
  expect(next({}, ['agy', 'claude'])).toMatchObject({ id: 'codex' });                         // team or third, as the account policy allows
  expect(next({ claude: 96 }, ['agy'])).toMatchObject({ id: 'codex' });
  expect(next({ claude: 96, codex: [100, 100] }, ['agy'])).toBeNull();                       // only the banned default has room left
  expect(next({}, ['agy', 'claude', 'codex'])).toBeNull();
});

test('code subagents spread: a subscription left out of the draw is not taken, and each codex account is one of its own', () => {
  const root = mkdtempSync(join(tmpdir(), 'mission-brain-spread-'));
  try {
    const door = rig(root, {});
    const ask = (avoid: string[], out: string[] = []) => missionBrainFor(door, { backends: [], hqHost: 'hq', probe: READY, relay: () => ({ why: 'sim' }),
      account: (_h, _p, account) => out.includes(account) ? 'signed out' : null }, { host: 'hand-a', native: true, relay: false, capsule: true, avoid });
    const key = (avoid: string[], out?: string[]) => { const b = ask(avoid, out); return 'wait' in b ? 'wait' : [b.payer, b.account].filter(Boolean).join(':'); };
    const seen: string[] = [];
    for (let next = key(seen); next !== 'wait'; next = key(seen)) { expect(seen).not.toContain(next); seen.push(next); }
    expect(seen).toContain('codex:team');
    expect(seen).toContain('codex:third');
    expect(seen).not.toContain('codex:default');
    expect(key(seen.filter(k => k !== 'codex:third'))).toBe('codex:third');
    expect(key(seen.filter(k => k !== 'codex:third'), ['third'])).toBe('wait');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// 12-23: Claude in child harnesses stood at 0 of 5 and stayed first in the order, because ten runs are needed before rates are compared.
test('no answer on five servers: one goal at a time in that kind of body, and one result opens the brain again', () => {
  const no = (route: string, n = 5) => Array.from({ length: n }, () => ({ provider: 'claude', route, ok: false }));
  const yes = (route: string) => ({ provider: 'claude', route, ok: true });
  const payers = (history: O['history']) => Object.values(place({ history, use: { agy: 96 }, hosts: TWO, goals: [{}, {}, {}] }).ledger.batches).map(b => b.brain?.payer).sort();
  expect(payers([])).toEqual(['claude', 'claude', 'claude']);
  expect(payers(no('mission:claude', 4))).toEqual(['claude', 'claude', 'claude']);
  const one = payers(no('mission:claude'));
  expect(one.filter(x => x === 'claude')).toHaveLength(1);          // it still gets work: a repaired cause shows by itself
  expect(one).toHaveLength(3);                                       // and nothing waits: the others go to the next brain
  expect(payers(no('claude-acp'))).toEqual(['claude', 'claude', 'claude']);   // capsules failed · missions are another body
  expect(payers(no('mission:claude').map(h => ({ ...h, cause: 'turn-count-limit' })))).toEqual(['claude', 'claude', 'claude']);   // the goal ended them
  expect(payers([...no('mission:claude'), yes('mission:claude')])).toEqual(['claude', 'claude', 'claude']);
});
