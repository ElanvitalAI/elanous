import { spawn, spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, expect, test } from 'bun:test';
import { parse } from 'yaml';
import { resetOpsValuesMemo, setOpsValue } from '../../../kit/ops-values/live';
import type { LLMOpts, LLMProvider } from '../../../llm/types';
import { RelayAdmission } from '../../../llm/brain-relay/admission';
import { loadRelayPolicy, parseRelayPolicy } from '../../../llm/brain-relay/policy';
import { liveRelayPinFacts, writeRelayUrl } from '../../../llm/brain-relay/serve-facts';
import { liveCapsulePin, liveDeps, loadFleetConductorPolicy, nodePlace, readLedger, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes';
import { resetResourceFactsCache } from '../../../kit/resource-facts/facts';
import { liveRelayBackends } from '../../../kit/fleet-conductor/mission-brain';
import { liveBrainDoor, thisHost } from '../../../kit/brain-door';
import { liveRelayReach, relayShut, spotKeyBackends } from '../../../kit/fleet-conductor/named-relay-pin';
import { resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir';
import { askLeavingSpots } from '../../../res-graphs/spot-leaving-ask';
import { acceptSpotSignal, adviseLeaving, saidLeaving, spotDrain } from '../../../worker/spot-park';
import { makePregatePullHandlers } from '../../../llm/brain-relay/pregate-pull';
import { makeBrainRelayHandler, type RelayAuditRow } from '../../../llm/brain-relay/server';
import { releaseReturnedSpots, spotKeyOf } from '../../../llm/brain-relay/spot-key';
import { _resetRelayClientForTest, makeHqRelayProvider } from '../../../llm/brain-relay/client';
import { _resetKeyCacheForTests } from '../../../config';
import { emptyFleet, loadSpotPolicy, offerArg, relayReadiness, runSpotNode, saveFleet, transportArgs, writeGoingAway, type SpotFleet, type SpotWorker } from '../../../res-graphs/spot-workers';
import { defaultSpotHost, issueStaticLease, readStaticLeaseRecords, renewStaticLease, revokeStaticLeases, staticLeaseStatus, type StaticLeaseDeps } from '../../../secret/static-lease';
import { liveBatchRemote } from '../../../worker/fleet-batch-remote';
import { resourceFacts } from '../../../kit/resource-facts';
import { spotWorld } from '../fleet/guardian-spot-workers';

const ROOT = join(import.meta.dir, '../../../..'), MIX = join(ROOT, 'graphs/policies/llm/mix.yaml'), IP = '100.64.0.1';
const dirs: string[] = [];
const temp = () => { const d = mkdtempSync(join(tmpdir(), 'spot-agy-')); dirs.push(d); return d; };
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const on = (enabled = true, backends?: string[]) => { const doc = parse(readFileSync(MIX, 'utf8')); Object.assign(doc.hq_relay.spot_key, { enabled, ...(backends ? { backends } : {}) }); return parseRelayPolicy(doc).policy; };

function world() {
  const notices: string[] = [];
  const configDir = temp(), sent: { op: string; value?: string }[] = [], ran: string[] = [], codes: (string | undefined)[] = [], rows: RelayAuditRow[] = [];
  let policy = on(), clock = Date.now(), hold: Promise<void> | null = null, moved = 0, next = 'codex', told: string[] = [], opened: readonly string[] | undefined;
  const row = { host: 'rented', market: 'spot', state: 'ready', tailnetIp: IP } as SpotWorker;
  const fleet = { workers: [row] } as unknown as SpotFleet;
  const deps: StaticLeaseDeps = { configDir: () => configDir, policy: () => ({ allowedHosts: [] }), log() {}, now: () => clock, readSourceValue: async () => 'the-shared-hq-key',
    spotHost: () => true, spotKey: () => policy.spotKey ?? null,
    tailnetStatus: () => ({ BackendState: 'Running', Peer: { rented: { HostName: 'rented', DNSName: 'rented.sim.invalid.', TailscaleIPs: [IP], Online: true } } }),
    ssh: (_d, _s, stdin) => { sent.push(JSON.parse(stdin)); return { status: 0 }; } };
  const provider = { name: 'fake', defaultModel: 'fake', available: () => true, async *chat() {}, async *streamChat(_m: unknown, o: LLMOpts) { ran.push('turn'); if (o.model === 'codex') o.onResolvedAccount?.('team'); await hold; yield { type: 'text', delta: 'ok' }; } } as unknown as LLMProvider;
  let peer = IP;
  // the real notice door: it asks the tailnet who is calling
  let tailnet = true;
  const door = makePregatePullHandlers({ stateRoot: () => configDir, now: () => clock, peers: async () => !tailnet ? [] : [{ hostName: 'rented', dnsName: 'rented', ips: [IP], online: true }, { hostName: 'other', dnsName: 'other', ips: ['100.64.0.2'], online: true }],
    hosts: () => ['rented', 'other'].map(host => ({ host, state: 'active', hq: false, tags: ['billing:spot'], preemptible: true })), healSpot: async (_r, host, signal) => { notices.push(`${host}:${signal}`); } });
  const admission = new RelayAdmission(policy);
  const handler = makeBrainRelayHandler({ now: () => clock, policy: () => policy, admission, token: () => 'the-shared-hq-key',
    spotKey: (bearer, from) => spotKeyOf(bearer, from, policy, readStaticLeaseRecords(configDir), fleet, clock),
    tailnetPeer: () => peer, refOf: id => ({ ref: id, provider: id }), provider: () => provider, next: (tried, open) => { moved++; told = tried.map(t => t.id); opened = open; return { id: next, why: 'free' }; }, endSession: () => 0,
    record: r => { codes.push(r.code); rows.push(r); }, shipMission: async () => ({ ok: true, head: 'x', url: 'x' }), spotNotice: door.spotNotice,
    pullPregateEnvelope: async () => ({ ok: true, envelope: null }), uploadPregateReceipt: async () => ({ ok: true, already: false, collected: true }) });
  const call = async (key: string, path = '', body: Record<string, unknown> | null = {}) => {
    const r = await handler.handle(new Request(`http://${IP}/v1/brain/relay${path}`, { method: body ? 'POST' : 'GET', headers: { authorization: `Bearer ${key}` },
      ...(body ? { body: JSON.stringify({ capsule: 'c', backend: 'agy', messages: [{ role: 'user', content: 'x' }], ...body }) } : {}) }));
    return { status: r.status, text: await r.text() };
  };
  return { handler, notices, noTailnet: () => { tailnet = false; }, now: () => clock, deps, sent, ran, codes, rows, row, fleet, configDir, call, admission, moved: () => moved, told: () => told, opened: () => opened, name: (id: string) => { next = id; }, key: () => sent.filter(s => s.op === 'install').at(-1)!.value!,
    set: (p: typeof policy) => { policy = p; }, from: (p: string) => { peer = p; }, later: (ms: number) => { clock += ms; }, block: (p: Promise<void> | null) => { hold = p; } };
}
/** The agy turns that rented servers may run at once: their own share of its seats (SPOT host group, 12-28). */
const spotSeats = () => { const agy = on().backends.agy!; return agy.maxSessionsByHostGroup?.spot ?? agy.maxSessions; };
const issue = async (w: ReturnType<typeof world>) => { expect(await issueStaticLease({ id: 'brain-relay', to: 'rented' }, w.deps)).toMatchObject({ ok: true }); return w.key(); };

test('it ships off: no key is issued and a key from before opens nothing', async () => {
  expect(loadRelayPolicy(MIX).policy.spotKey).toBeUndefined();
  const w = world(); const key = await issue(w);
  expect((await w.call(key)).status).toBe(200);
  w.set(on(false));
  expect((await w.call(key)).status).toBe(401);
  expect(await issueStaticLease({ id: 'brain-relay', to: 'rented' }, w.deps)).toMatchObject({ ok: false, reason: 'spot-host' });
});

test('a body keeps working when HQ renews its key, waits out the moment HQ writes it down, and stops when the key is taken back', async () => {
  const w = world(), dir = temp(), was = process.env.ELANOUS_KEY_CACHE_DIR;
  process.env.ELANOUS_KEY_CACHE_DIR = dir; _resetKeyCacheForTests(); _resetRelayClientForTest();
  const copy = () => writeFileSync(join(dir, 'elanous_brain_relay_token'), w.key());
  let onWait = () => {};
  const body = makeHqRelayProvider('agy', { url: () => `http://${IP}`, capsuleBase: () => 'c', log() {}, fallback: async () => null, sleep: async () => onWait(),
    fetch: ((input: URL, init: RequestInit) => w.handler.handle(new Request(input, init))) as unknown as typeof fetch });
  const turn = async () => { for await (const _ of body.streamChat!([{ role: 'user', content: 'x' }], {})) { /* to its end */ } };
  try {
    const old = await issue(w); copy();
    await turn();
    // HQ renews at half the key's life, and at once when a brain is opened for spots. The body still remembers the old one.
    for (const renew of [() => w.later(on().spotKey!.ttlMs * 0.6), () => w.set(on(true, ['agy', 'codex']))]) {
      renew(); expect(await renewStaticLease({ id: 'brain-relay', to: 'rented' }, w.deps)).toMatchObject({ action: 'renewed' }); copy();
      expect((await w.call(old)).status).toBe(401);
      await turn();
    }
    // The new copy is on the machine a moment before HQ knows it.
    w.row.state = 'launching'; onWait = () => { w.row.state = 'ready'; };
    await turn();
    onWait = () => {};
    await revokeStaticLeases({ id: 'brain-relay', to: 'rented' }, w.deps);
    w.codes.length = 0;
    await expect(turn()).rejects.toThrow('unauthorized');
    expect(new Set(w.codes)).toEqual(new Set(['unauthorized']));
    expect(w.ran).toHaveLength(4);
  } finally {
    if (was === undefined) delete process.env.ELANOUS_KEY_CACHE_DIR; else process.env.ELANOUS_KEY_CACHE_DIR = was;
    _resetKeyCacheForTests();
  }
});

test('the key is the spot\'s own and opens agy turns only', async () => {
  const w = world(); const key = await issue(w);
  expect(key).toMatch(/^esk_/);
  expect(JSON.stringify(readStaticLeaseRecords(w.configDir))).not.toContain(key);
  expect(await issueStaticLease({ id: 'openrouter', to: 'rented' }, w.deps)).toMatchObject({ ok: false, reason: 'spot-host' });
  expect((await w.call(key)).status).toBe(200);
  for (const backend of ['codex', 'claude', 'grok']) expect((await w.call(key, '', { backend })).text).toContain('spot-scope');
  expect((await w.call(key, '', { backend: 'secret text' })).status).toBe(403);
  expect(w.rows.filter(r => r.code === 'spot-scope').map(r => r.backend)).toEqual(['codex', 'claude', 'grok', 'unlisted']); // the row says what was asked
  for (const path of ['/ship-mission', '/pregate/pull', '/pregate/receipt']) expect((await w.call(key, path)).status).toBe(403);
  const status = JSON.parse((await w.call(key, '/status', null)).text);
  expect([status.order, status.slots.map((s: { backend: string }) => s.backend)]).toEqual([['agy'], ['agy']]);
  expect(w.ran).toHaveLength(1);
});

test('SPOT-KEY-CARRIES-NOTICE · a spot says with its own key that the cloud takes it back, for itself only, and its word alone does nothing', async () => {
  const w = world(), key = await issue(w), time = '2026-12-23T03:17:44Z';
  const say = (signal: string, host = 'rented', more = {}) => w.call(key, '/spot', { host, signal, time, ...more });
  expect((await say('test')).status).toBe(200);   // the check before it gets work
  expect((await say('rebalance')).status).toBe(200);
  const advised = () => spotDrain(w.configDir, 'rented', w.now());
  expect([advised()?.signal, saidLeaving(w.configDir, w.now())]).toEqual(['rebalance', []]);   // no new work, and nobody takes the running work
  expect((await say('interrupt', 'other')).status).toBe(403);
  expect(saidLeaving(w.configDir, w.now())).toEqual([]);
  expect((await say('interrupt')).status).toBe(200);
  expect(saidLeaving(w.configDir, w.now())).toEqual(['rented']);
  expect([w.notices, advised()?.signal]).toEqual([[], 'rebalance']);   // nothing is moved or marked on the machine's word
  expect(w.codes).toEqual(expect.arrayContaining(['notice-rebalance', 'notice-interrupt']));
  expect((await say('park')).status).toBe(400);
  expect((await say('interrupt', 'rented', { pad: 'x'.repeat(on().spotKey!.notice.maxBytes) })).status).toBe(400);
  w.from('100.64.0.2');
  expect((await say('interrupt', 'other')).status).toBe(401);   // the key counts on its own machine only
  w.from(IP); w.noTailnet();
  expect((await say('interrupt')).status).toBe(403);   // HQ cannot tell who is calling
});

test('SPOT-KEY-CARRIES-NOTICE · advice keeps new work away for a time, ends by itself, and said again it does not start anew', async () => {
  const w = world(), key = await issue(w), { adviceMs } = on().spotKey!.notice, drain = () => spotDrain(w.configDir, 'rented', w.now())?.signal;
  const advise = async (time: string) => (await w.call(key, '/spot', { host: 'rented', signal: 'rebalance', time })).status;
  expect([await advise('2026-12-23T03:17:44Z'), drain()]).toEqual([200, 'rebalance']);
  w.later(adviceMs - 1); expect([await advise('2026-12-23T03:17:44Z'), drain()]).toEqual([200, 'rebalance']);   // the same advice near the end adds no time
  w.later(1); expect(drain()).toBeUndefined();
  adviseLeaving(w.configDir, 'rented', '2026-12-23T03:17:44Z', w.now(), w.now() + adviceMs); expect(drain()).toBeUndefined();
  adviseLeaving(w.configDir, 'rented', '2026-12-23T03:00:00Z', w.now(), w.now() + adviceMs); expect(drain()).toBeUndefined();   // older
  adviseLeaving(w.configDir, 'rented', '2026-12-23T05:00:00Z', w.now(), w.now() + adviceMs); expect(drain()).toBe('rebalance');
  acceptSpotSignal(w.configDir, 'rented', 'interrupt', '2026-12-23T05:30:00Z', w.now(), () => {}, () => {});
  adviseLeaving(w.configDir, 'rented', '2026-12-23T06:00:00Z', w.now(), w.now() + adviceMs);
  w.later(adviceMs * 2); expect(drain()).toBe('interrupt');   // a reclaim the cloud confirmed stays
});

test('SPOT-KEY-CARRIES-NOTICE · each signal has its own limit for a minute, so advice said too often never blocks the notice', async () => {
  const w = world(), key = await issue(w), time = '2026-12-23T03:17:44Z', { perMin, askMs } = on().spotKey!.notice;
  const say = async (signal: string) => (await w.call(key, '/spot', { host: 'rented', signal, time })).status;
  for (let i = 0; i < perMin; i++) expect(await say('rebalance')).toBe(200);
  expect([await say('rebalance'), await say('interrupt')]).toEqual([429, 200]);
  w.later(61_000);
  expect(await say('rebalance')).toBe(200);
  w.later(askMs);
  expect(saidLeaving(w.configDir, w.now())).toEqual([]);   // a hint the cloud never confirmed ends by itself
});

test('SPOT-KEY-CARRIES-NOTICE · HQ asks the cloud about a spot that said so, also without work, and acts only on the cloud\'s answer', async () => {
  const w = world(), key = await issue(w), root = w.configDir, at = new Date(w.now()).toISOString();
  mkdirSync(join(root, 'spot-workers'));
  writeFileSync(join(root, 'spot-workers/fleet.json'), JSON.stringify({ workers: [{ host: 'rented', market: 'spot', state: 'ready', instanceId: 'i-1', offerId: 'a', provider: 'aws' }] }));
  let taken = false; const asked: unknown[] = [];
  const pass = () => askLeavingSpots(root, w.now(), [], { root, askS: 5, goingAwayDir: join(root, 'going-away'), writeGoingAway, offer: () => ({ provider: 'aws', region: 'sim' }),
    ask: arg => { asked.push(arg.instanceIds); return { status: 0, stdout: JSON.stringify({ asked: true, leaving: taken ? [{ instanceId: 'i-1', code: 'marked-for-termination', noticeAt: at, goneBy: at }] : [] }) }; } });
  pass();
  expect(asked).toEqual([]);   // nobody said anything and nothing runs: the cloud is not asked
  expect((await w.call(key, '/spot', { host: 'rented', signal: 'interrupt', time: at })).status).toBe(200);
  expect([pass()?.leaving, asked, spotDrain(root, 'rented')]).toEqual([[], [['i-1']], null]);
  taken = true;
  pass();
  expect(spotDrain(root, 'rented')?.signal).toBe('interrupt');
});

test('a full agy makes the next spot turn wait; it never moves to another brain', async () => {
  const w = world(); const key = await issue(w);
  const max = spotSeats();
  let open!: () => void; w.block(new Promise<void>(r => { open = r; }));
  const turns = Array.from({ length: max + 1 }, (_, i) => w.call(key, '', { capsule: `c${i}` }));
  while (!w.admission.snapshot().find(s => s.backend === 'agy')!.queued) await Bun.sleep(1);
  expect(w.ran).toHaveLength(max);
  open();
  expect((await Promise.all(turns)).map(t => t.status)).toEqual(turns.map(() => 200));
  expect(w.moved()).toBe(0);
});

test('SPOT-KEY-BACKENDS: a key opens the listed brains only, and the list on the key and the list in the policy must both name one', async () => {
  const both = on(true, ['agy', 'codex']);
  expect(parseRelayPolicy(parse(readFileSync(MIX, 'utf8'))).policy.spotKey).toBeUndefined();
  expect(on().spotKey!.backends).toEqual(['agy']);
  expect(on(true, ['agy', 'codex', 'claude']).spotKey!.backends).toEqual(['agy', 'codex', 'claude']); // CEO 12-25: Claude on a rented server, by the relay only
  for (const bad of [['grok'], ['agy', 'grok'], ['openrouter'], []]) expect(on(true, bad).spotKey).toBeUndefined();
  const w = world(); const old = await issue(w);
  w.set(both); // codex is switched on: a key from before does not open it, the next renewal brings one that does
  expect((await w.call(old, '', { backend: 'codex' })).status).toBe(403);
  expect(await renewStaticLease({ id: 'brain-relay', to: 'rented' }, w.deps)).toMatchObject({ action: 'renewed', record: { spotKey: { backends: ['agy', 'codex'] } } });
  const key = w.key();
  expect((await w.call(old)).status).toBe(401);
  for (const backend of ['agy', 'codex']) expect((await w.call(key, '', { backend })).status).toBe(200);
  // the ledger says which subscription account a spot's codex turn used
  expect(w.rows.filter(r => r.outcome === 'ok').map(r => [r.backend, r.account, r.peer])).toEqual([['agy', undefined, IP], ['codex', expect.stringMatching(/^acct-/), IP]]);
  for (const backend of ['claude', 'grok', 'openrouter']) expect((await w.call(key, '', { backend })).status).toBe(403);
  const order = JSON.parse((await w.call(key, '/status', null)).text).order as string[];
  expect([...order].sort()).toEqual(['agy', 'codex']);
  w.set(on()); // codex is taken off again: the same key stops opening it at once
  expect((await w.call(key, '', { backend: 'codex' })).status).toBe(403);
  expect((await w.call(key)).status).toBe(200);
});

test('SPOT-KEY-BACKENDS: HQ gives a spot only a brain its key opens now — before and after the key is replaced, and after codex is taken off', async () => {
  const w = world(), state = w.configDir, was = process.env.ELANOUS_STATE_DIR; await issue(w);
  const all = Object.keys(on().backends).map(id => ({ id }));
  const values = async (key: string, value: string) => {
    resetOpsValuesMemo();
    expect(await setOpsValue({ key: `llm/mix.yaml#hq_relay.spot_key.${key}`, value, by: 'OP', why: 'scene' }, { stateRoot: state })).toMatchObject({ ok: true });
    resetOpsValuesMemo();
  };
  const seen = (host = 'rented') => [spotKeyBackends(host, all).map(b => b.id).sort(), ['agy', 'codex'].filter(b => !relayShut(b, { ...liveRelayReach(host, b, true), facts: { url: 'x', backend: b, why: '' } })),
    liveRelayPinFacts({ kind: 'spot-capsule', onHq: false, host }).backend];
  process.env.ELANOUS_STATE_DIR = state; setElanousConfigDir(w.configDir);
  try {
    await values('enabled', 'true');
    expect(seen()).toEqual([['agy'], ['agy'], 'agy']);
    await values('backends', 'agy,codex'); w.set(on(true, ['agy', 'codex']));
    expect(seen()).toEqual([['agy'], ['agy'], 'agy']);                     // the key of before opens agy only
    expect(spotKeyBackends('not-leased-yet', all).map(b => b.id).sort()).toEqual(['agy', 'codex']);
    expect(await renewStaticLease({ id: 'brain-relay', to: 'rented' }, w.deps)).toMatchObject({ action: 'renewed' });
    expect(seen().slice(0, 2)).toEqual([['agy', 'codex'], ['agy', 'codex']]);
    await values('backends', 'codex');
    expect(seen()).toEqual([['codex'], ['codex'], 'codex']);
    await values('backends', 'agy');                                       // codex is taken off: the same key gives agy only
    expect(seen()).toEqual([['agy'], ['agy'], 'agy']);
  } finally { resetElanousConfigDir(); if (was === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = was; resetOpsValuesMemo(); }
});

test('SPOT-KEY-BACKENDS: the doors that pick — the capsule and the pin of a spot take only what its key opens now, with codex first in the order', async () => {
  const w = world(), state = w.configDir, keep = Object.fromEntries(['ELANOUS_STATE_DIR', 'LLM_POLICY_PACK_DIR', 'RESOURCE_FACTS_LEDGER'].map(k => [k, process.env[k]]));
  await issue(w);
  const pack = join(temp(), 'llm'), ledger = join(state, 'facts.jsonl');
  cpSync(dirname(MIX), pack, { recursive: true });
  writeFileSync(join(pack, 'mix.yaml'), readFileSync(MIX, 'utf8').replace('order: [agy, codex,', 'order: [codex, agy,'));
  writeFileSync(ledger, `${JSON.stringify({ event: 'world-actor', at: new Date().toISOString(), by: 'GUARDIAN', actor: { id: 'host:rented', kind: 'host', mode: 'owner', registered: true, host: 'rented',
    meta: { preemptible: true, roles: ['hand'], health: 'ready' } } })}\n`);
  Object.assign(process.env, { ELANOUS_STATE_DIR: state, LLM_POLICY_PACK_DIR: pack, RESOURCE_FACTS_LEDGER: ledger }); setElanousConfigDir(w.configDir); resetResourceFactsCache();
  const value = async (key: string, v: string) => { resetOpsValuesMemo();
    expect(await setOpsValue({ key: `llm/mix.yaml#hq_relay.spot_key.${key}`, value: v, by: 'OP', why: 'scene' }, { stateRoot: state })).toMatchObject({ ok: true }); resetOpsValuesMemo(); };
  const fleet = loadFleetConductorPolicy(), pin = () => liveRelayPinFacts({ kind: 'spot-capsule', onHq: false, host: 'rented' }).backend;
  // what a capsule on the spot thinks with · null = its goals wait; the paid provider is off in every answer
  const capsule = (full: string[] = []) => { const p = liveCapsulePin(fleet, 'rented', false, () => null, () => null, { busy: [], full });
    if (p.wait) { expect(p.env).toBeUndefined(); return null; }
    expect(p.env).toMatchObject({ ELANOUS_PAID_FALLBACK: '0' }); return p.env!.ELANOUS_LLM_MODEL; };
  try {
    writeRelayUrl('http://100.64.0.9:7777');
    const door = liveBrainDoor(); for (const b of liveRelayBackends(door)) door.signin(thisHost(), b.provider, true, 'scene');
    for (const account of ['team', 'third']) door.signin(thisHost(), 'codex', true, 'scene', account); // a codex account counts only where its own sign-in was read
    await value('enabled', 'true'); await value('backends', 'agy,codex'); w.set(on(true, ['agy', 'codex']));
    expect([pin(), capsule(), capsule(['agy'])]).toEqual(['agy', 'hq:agy', null]);           // codex is listed, the key is the one of before
    expect(await renewStaticLease({ id: 'brain-relay', to: 'rented' }, w.deps)).toMatchObject({ action: 'renewed' });
    expect([pin(), capsule(), capsule(['agy']), capsule(['agy', 'codex:team'])]).toEqual(['codex', 'hq:agy', 'hq:codex', 'hq:codex']); // the new key opens it, on either account
    expect(capsule(['agy', 'codex:team', 'codex:third'])).toBeNull();
    // BATCH-SPOT-OWN-BRAINS: a batch (the canary) launches through the real transport. With only a brain outside the key free, it waits.
    const batch = async (free: string[]) => {
      for (const b of liveRelayBackends(door)) door.signin(thisHost(), b.provider, free.includes(b.id), 'scene');
      const lines: string[] = [];
      const remote = liveBatchRemote('https://example.invalid/repo', 30_000, { policy: fleet, exec: argv => { lines.push(argv.at(-1)!); return spawn(process.execPath, ['-e', 'process.exit(255)'], { stdio: 'pipe' }); } },
        { harvestAtHq: true, repo: ROOT, facts: resourceFacts({ fresh: true }) });
      const goal = { id: 'g', goal: 'change' } as unknown as Parameters<typeof remote.run>[1];
      const said = await remote.run('rented', goal, new AbortController().signal).catch(e => e);
      return /ELANOUS_LLM_MODEL=(hq:\w+)/.exec(lines.join('\n').replace(/[\\']/g, ''))?.[1] ?? (said.envelope?.state === 'refused' ? 'waits' : String(said));
    };
    expect([await batch(['claude']), await batch(['claude', 'agy'])]).toEqual(['waits', 'hq:agy']);
    for (const b of liveRelayBackends(door)) door.signin(thisHost(), b.provider, true, 'scene');
    // RELAY-SEAT-FULL-NEXT-BRAIN: the placement with the live pick: a brain whose HQ seats are all taken is passed over for the next one of the key.
    const live = liveDeps({ input: { vars: { stateRoot: state, seatState: state } } } as never), relay = on(true, ['agy', 'codex']), dir = join(state, 'loop-agents/fleet-conductor'), at = new Date().toISOString();
    mkdirSync(dir, { recursive: true });
    const placedOn = (full: string[]) => {
      writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { A: { id: 'A', title: 'A', version: 'sim', kind: 'implement', world: 'ops', priority: 'P0', route: 'goal', done: '', why: '', status: 'verified', attempts: 0, at, triedHosts: [], goal: 'Edit.' } }, pregates: {},
        batches: Object.fromEntries(full.map(b => [b, { id: b, host: 'elsewhere', goals: Array(relay.backends[b]!.maxSessions).fill('x'), at, state: 'placed', account: null, executionPath: 'capsule', relayBody: true, relayBackend: b, hostClass: 'spot' }])) }));
      const d = { dir, now: new Date(), policy: fleet, runId: 'sim', ports: { prView: () => null, hosts: () => ['rented'], preemptible: () => true, relaySeats: () => ({ policy: relay, errors: [] }), launch: () => ({ ok: true, detail: 'started' }), accountPin: live.ports.accountPin } as unknown as ConductorPorts };
      nodePlace(d);
      const l = readLedger(d); return Object.values(l.batches).find(b => b.goals.includes('A'))?.relayBackend ?? l.goals.A!.brainWait?.why;
    };
    expect([placedOn([]), placedOn(['agy']), placedOn(['agy', 'codex'])]).toEqual(['agy', 'codex', expect.stringContaining('relay seats')]);
    await value('backends', 'agy');
    expect([pin(), capsule(), capsule(['agy'])]).toEqual(['agy', 'hq:agy', null]);           // codex is taken off, the key still names it
  } finally {
    for (const [k, v] of Object.entries(keep)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    resetElanousConfigDir(); resetOpsValuesMemo(); resetResourceFactsCache();
  }
});

test('SPOT-KEY-BACKENDS: a full brain hands the turn to another one of the key; a paid or unlisted answer is not taken, the turn waits', async () => {
  for (const [next, movedTo] of [['codex', 'codex'], ['openrouter', null], ['claude', null]] as const) {
    const w = world(); w.set(on(true, ['agy', 'codex'])); const key = await issue(w); w.name(next);
    let open!: () => void; w.block(new Promise<void>(r => { open = r; }));
    const max = spotSeats(), slot = (id: string) => w.admission.snapshot().find(s => s.backend === id)!;
    const turns = Array.from({ length: max + 1 }, (_, i) => w.call(key, '', { capsule: `c${i}` }));
    while (movedTo ? !slot(movedTo).running : !slot('agy').queued) await Bun.sleep(1);
    expect(w.moved()).toBe(1);
    // the brain door is told what was tried and that only the brains of the key are open (12-28: naming the others as tried used up its limit)
    expect([w.told(), w.opened()]).toEqual([['agy'], ['agy', 'codex']]);
    expect(Object.keys(on().backends).filter(id => slot(id).running)).toEqual(movedTo ? ['agy', movedTo].sort((a, b) => Object.keys(on().backends).indexOf(a) - Object.keys(on().backends).indexOf(b)) : ['agy']);
    open();
    const done = await Promise.all(turns);
    expect(done.map(t => t.status)).toEqual(turns.map(() => 200));
    expect(done.map(t => JSON.parse(t.text.split('\n')[0]!).admitted.backend)).toEqual([...Array(max).fill('agy'), movedTo ?? 'agy']);
  }
});

test('a notice, a return, a revocation, the end of the lease or another machine ends the key at once', async () => {
  for (const end of [
    (w: ReturnType<typeof world>) => { w.row.notice = {} as never; }, (w: ReturnType<typeof world>) => { w.row.endedAt = 'x'; }, (w: ReturnType<typeof world>) => { w.row.state = 'failed'; },
    (w: ReturnType<typeof world>) => revokeStaticLeases({ to: 'rented' }, w.deps), (w: ReturnType<typeof world>) => w.later(on().spotKey!.ttlMs), (w: ReturnType<typeof world>) => w.from('100.64.0.2')]) {
    const w = world(); const key = await issue(w);
    w.row.state = 'draining'; expect((await w.call(key)).status).toBe(200); // its running work still ends
    w.row.state = 'ready';
    await end(w);
    expect((await w.call(key)).status).toBe(401);
  }
});

test('a turn that waited for its slot is refused when the notice came meanwhile', async () => {
  const w = world(); const key = await issue(w);
  let open!: () => void; w.block(new Promise<void>(r => { open = r; }));
  const max = spotSeats();
  const turns = Array.from({ length: max + 1 }, (_, i) => w.call(key, '', { capsule: `c${i}` }));
  while (!w.admission.snapshot().find(s => s.backend === 'agy')!.queued) await Bun.sleep(1);
  w.row.notice = {} as never; open();
  expect((await Promise.all(turns)).map(t => t.status)).toEqual([...Array(max).fill(200), 401]);
  expect(w.ran).toHaveLength(max);
  expect(w.admission.snapshot().find(s => s.backend === 'agy')!.running).toBe(0);
});

test('an unread fleet ledger gives a host neither the shared key nor one of its own', async () => {
  const w = world();
  for (const spotHost of [() => { throw new Error('no ledger'); }]) for (const run of [issueStaticLease, renewStaticLease]) {
    expect(await run({ id: 'brain-relay', to: 'rented' }, { ...w.deps, policy: () => ({ allowedHosts: ['rented'] }), spotHost })).toMatchObject({ ok: false, reason: 'spot-host' });
  }
  expect(w.sent).toEqual([]);
});

test('a spot with a reclaim notice, or one that ended, gets no new key and no renewal; a voluntary drain still does', async () => {
  const seat = temp(), was = process.env.ELANOUS_SEAT_STATE; process.env.ELANOUS_SEAT_STATE = seat;
  try {
    const w = world(), deps = { ...w.deps, spotHost: undefined };
    const put = (...rows: Partial<SpotWorker>[]) => saveFleet({ root: join(seat, 'RES', 'graph-state') } as never, { ...emptyFleet(), workers: rows.map(row => ({ ...w.row, ...row }) as SpotWorker) });
    put({ state: 'draining' });
    expect(await issueStaticLease({ id: 'brain-relay', to: 'rented' }, deps)).toMatchObject({ ok: true });
    const sent = w.sent.length;
    for (const row of [{ notice: { noticeAt: 'x' } as never }, { state: 'retired', endedAt: '2026-12-22T09:00:00Z' }] as Partial<SpotWorker>[]) {
      put(row);
      for (const run of [issueStaticLease, renewStaticLease]) expect(await run({ id: 'brain-relay', to: 'rented' }, deps)).toMatchObject({ ok: false, reason: 'spot-host' });
    }
    expect(w.sent).toHaveLength(sent);
    // An address the cloud handed to the next machine belongs to the machine that runs.
    put({ publicIp: '203.0.113.7' }, { host: 'before', publicIp: '203.0.113.7', state: 'retired', endedAt: '2026-12-22T08:00:00Z' });
    expect(defaultSpotHost('203.0.113.7')).toBe(true);
  } finally { if (was === undefined) delete process.env.ELANOUS_SEAT_STATE; else process.env.ELANOUS_SEAT_STATE = was; }
});

test('the reason tells a spot without an address from one whose relay does not answer', async () => {
  const kit = (status: { ok: boolean; missing?: 'url' | 'token'; detail: string }) => ({ hqUrl: () => ({ url: 'http://hq.sim.invalid', why: '' }), writeUrl: async () => ({ ok: true, detail: '' }), renew: async () => ({ ok: true, detail: '' }), status: async () => status });
  expect((await relayReadiness(kit({ ok: false, detail: 'The operation timed out.' }), 'rented')).relay).toBe('unreachable');
  expect((await relayReadiness(kit({ ok: false, missing: 'url', detail: '' }), 'rented')).relay).toBe('missing-url');
  expect((await relayReadiness(kit({ ok: false, missing: 'token', detail: '' }), 'rented')).relay).toBe('no-token');
  // HQ has the address and could not write it there: the spot is out of reach, not without an address.
  for (const writeUrl of [async () => ({ ok: false, detail: 'ssh: Connection reset by peer' }), async () => { throw new Error('Connection timed out'); }]) {
    const lost = await relayReadiness({ ...kit({ ok: true, detail: '' }), writeUrl }, 'rented');
    expect(lost.relay).toBe('unreachable');
    expect(lost.why).toMatch(/not written on rented: .*Connection/);
  }
});

test('a shared lease from before becomes the spot\'s own at the first renewal, with the short life', async () => {
  const w = world(), shared = { ...w.deps, policy: () => ({ allowedHosts: ['rented'] }), spotHost: () => false };
  const day = 24 * 60 * 60_000;
  expect(await issueStaticLease({ id: 'brain-relay', to: 'rented', ttlMs: day }, shared)).toMatchObject({ ok: true });
  expect(w.key()).toBe('the-shared-hq-key');
  expect(await renewStaticLease({ id: 'brain-relay', to: 'rented' }, shared)).toMatchObject({ action: 'fresh' });
  const before = Date.now();
  expect(await renewStaticLease({ id: 'brain-relay', to: 'rented' }, w.deps)).toMatchObject({ ok: true, action: 'renewed', record: { ttlMs: on().spotKey!.ttlMs, spotKey: { backends: ['agy'] } } });
  expect(w.key()).toMatch(/^esk_/);
  expect(Date.parse(readStaticLeaseRecords(w.configDir).at(-1)!.expiresAt) - before).toBeLessThan(day / 2);
  expect((await w.call(w.key())).status).toBe(200);
  expect(await renewStaticLease({ id: 'brain-relay', to: 'rented' }, w.deps)).toMatchObject({ action: 'fresh' });
});

test('a drain longer than the key keeps its turns: the guardian\'s facts node renews until the work ends, and not after a notice', async () => {
  const w = world(), root = temp(); await issue(w);
  const fleet = spotWorld(root, { relay: { hqUrl: () => ({ url: 'http://100.64.0.9:7841', why: 'serving' }), writeUrl: async () => ({ ok: true, detail: '' }), status: async () => ({ ok: true, detail: '' }), notice: async () => ({ ok: true, detail: '' }),
    renew: async host => { const r = await renewStaticLease({ id: 'brain-relay', to: host }, w.deps); return { ok: r.ok, detail: '' }; } }, keyRefusal: () => null, placedBatches: () => ({}), deskRunning: () => ({}) });
  try {
    const offer = loadSpotPolicy().offers.find(o => o.provider === 'aws' && o.market === 'spot')!, at = fleet.now.toISOString();
    const life = on().spotKey!.ttlMs;
    const tick = async (ms: number) => {
      w.later(ms); fleet.tick(ms / 60_000); const d = fleet.deps();
      saveFleet(d, { ...emptyFleet(), workers: [{ ...offer, ...w.row, offerId: offer.id, roles: [d.policy.onboard.hand!.role], instanceId: 'i-1', hourlyUsd: 0, launchedAt: at, stateAt: at } as SpotWorker] });
      expect((await runSpotNode('facts', d)).outcome).toBe('ok');
    };
    w.row.state = 'draining';
    // three lives of the key, looked at four times in each
    for (let i = 0; i < 12; i++) { await tick(life / 4); expect((await w.call(w.key())).status).toBe(200); }
    expect(w.ran).toHaveLength(12);
    const n = w.sent.length;
    w.row.notice = { at, kind: 'instance-action' } as never; await tick(life * 0.6);
    expect(w.sent).toHaveLength(n);
    expect((await w.call(w.key())).status).toBe(401);
  } finally { fleet.restoreEnv(); }
}, 60_000);

test('when the renewal command keeps failing, the guardian\'s kit re-issues and one key stays alive', async () => {
  const home = temp(), state = join(home, 'state'), seat = join(home, 'seat-state'), config = join(home, 'config');
  const fake = (name: string, body: string) => writeFileSync(join(home, name), '#!/bin/bash\n' + body + '\n', { mode: 0o700 });
  const tailnet = { BackendState: 'Running', Peer: { rented: { HostName: 'rented', DNSName: 'rented.sim.invalid.', TailscaleIPs: [IP], Online: true } } };
  fake('eln', 'echo x >> "$FAKES/renewals"; exit 1'); fake('ssh', 'cat >> "$FAKES/sent"; echo >> "$FAKES/sent"'); fake('tailscale', `echo '${JSON.stringify(tailnet)}'`);
  for (const d of [state, config, join(home, '.ssh')]) mkdirSync(d, { recursive: true });
  expect(spawnSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', join(home, 'hostkey')]).status).toBe(0);
  writeFileSync(join(home, '.ssh', 'known_hosts'), `${IP} ${readFileSync(join(home, 'hostkey.pub'), 'utf8')}`);
  const was = process.env.ELANOUS_STATE_DIR; process.env.ELANOUS_STATE_DIR = state; resetOpsValuesMemo();
  try { expect(await setOpsValue({ key: 'llm/mix.yaml#hq_relay.spot_key.enabled', value: 'true', by: 'OP', why: 'scene: spot key on' }, { stateRoot: state })).toMatchObject({ ok: true }); }
  finally { if (was === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = was; resetOpsValuesMemo(); }
  saveFleet({ root: join(seat, 'RES', 'graph-state') } as never, { ...emptyFleet(), workers: [{ host: 'rented', market: 'spot', state: 'ready', tailnetIp: IP } as SpotWorker] });
  const script = `const { liveRelayKit, loadSpotPolicy } = await import(${JSON.stringify(join(ROOT, 'src/res-graphs/spot-workers.ts'))});
    const kit = liveRelayKit(${JSON.stringify(join(seat, 'RES', 'graph-state'))}, ${JSON.stringify(state)}, loadSpotPolicy()); const out = [];
    for (let i = 0; i < 3; i++) out.push(await kit.renew('rented')); console.log('OUT' + JSON.stringify(out));`;
  const r = spawnSync(process.execPath, ['-e', script], { cwd: ROOT, encoding: 'utf8', env: { ...process.env, HOME: home, PATH: `${home}:${process.env.PATH}`, FAKES: home,
    ELANOUS_STATE_DIR: state, ELANOUS_CONFIG_DIR: config, ELANOUS_SEAT_STATE: seat } });
  const out = JSON.parse(/^OUT(.*)$/m.exec(r.stdout)?.[1] ?? '[]') as { ok: boolean; detail: string }[];
  expect([out.map(o => o.ok), out.find(o => !o.ok)?.detail]).toEqual([[true, true, true], undefined]);
  expect(readFileSync(join(home, 'renewals'), 'utf8').trim().split('\n')).toHaveLength(3);
  const keys = readFileSync(join(home, 'sent'), 'utf8').split('\n').filter(l => l.startsWith('{')).map(l => (JSON.parse(l) as { value: string }).value);
  expect(new Set(keys).size).toBe(3);
  const leases = readStaticLeaseRecords(state);
  expect(leases.filter(l => staticLeaseStatus(l, Date.now()) === 'active')).toHaveLength(1);
  const fleet = { workers: [{ host: 'rented', market: 'spot', state: 'ready', tailnetIp: IP } as SpotWorker] };
  expect(keys.map(k => spotKeyOf(k, IP, on(), leases, fleet, Date.now())?.backends)).toEqual([undefined, undefined, ['agy']]);
}, 60_000);

test('a renewal replaces the key, and a returned spot leaves no active lease', async () => {
  const w = world(); const old = await issue(w);
  w.later(on().spotKey!.ttlMs * 0.6);
  expect(await renewStaticLease({ id: 'brain-relay', to: 'rented' }, w.deps)).toMatchObject({ ok: true, action: 'renewed' });
  expect([(await w.call(old)).status, (await w.call(w.key())).status]).toEqual([401, 200]);
  expect(await releaseReturnedSpots(w.fleet, w.deps)).toEqual([]);
  w.row.endedAt = 'x';
  expect(await releaseReturnedSpots(w.fleet, w.deps)).toEqual(['rented']);
  expect(readStaticLeaseRecords(w.configDir).filter(r => !r.revokedAt)).toEqual([]);
});

test('with the switch on, both ways to launch a spot still work, and only the tailnet boot names the HQ address', async () => {
  const state = temp(), home = temp(), was = process.env.ELANOUS_STATE_DIR;
  process.env.ELANOUS_STATE_DIR = state; resetOpsValuesMemo();
  try {
    // the switch and the serving relay as they are on HQ: an operating value and the relay's own url file
    expect(await setOpsValue({ key: 'llm/mix.yaml#hq_relay.spot_key.enabled', value: 'true', by: 'OP', why: 'scene: spot key on' }, { stateRoot: state })).toMatchObject({ ok: true });
    writeRelayUrl('http://100.64.0.9:7841');
    const policy = loadSpotPolicy(), offer = policy.offers.find(o => o.provider === 'aws' && o.market === 'spot')!;
    const prefixes = { relay: 'pl-a', github: 'pl-b', npm: 'pl-c', bun: 'pl-d', gcs: 'pl-e' };
    Object.assign(policy.gateway!, { prefixes, admin: 'relay-admin', group: 'sg-abcdef', family: 'sim-clean' });
    const fake = (name: string, body: string) => writeFileSync(join(home, name), '#!/bin/bash\n' + body + '\n', { mode: 0o700 });
    writeFileSync(join(home, 'group'), JSON.stringify({ SecurityGroups: [{ IpPermissions: [], IpPermissionsEgress: [{ IpProtocol: 'tcp', FromPort: 443, ToPort: 443, IpRanges: [], Ipv6Ranges: [], UserIdGroupPairs: [],
      PrefixListIds: Object.values(prefixes).map(PrefixListId => ({ PrefixListId })) }] }] }));
    fake('aws', `case "$1 $2" in 's3 cp') cat >/dev/null ;; 's3 presign') echo https://example.invalid/join ;; *get-caller-identity) echo 111111111111 ;; *describe-security-groups) cat "$HOME/group" ;;
      *describe-images) echo ami-1234 ;; *run-instances) while [[ $1 != --user-data ]]; do shift; done; cp "\${2#file://}" "$HOME/boot"; echo i-12345678 ;; *describe-instances) echo 192.0.2.1 ;; esac`);
    fake('ssh', 'cat >/dev/null 2>&1 </dev/stdin; exit 0'); fake('tailscale', 'exit 0'); fake('curl', 'exit 22'); fake('eln', `echo "export ${policy.providers.joinKeySecret}='synthetic'"`);
    writeFileSync(join(home, 'key'), 'synthetic'); writeFileSync(join(home, 'key.pub'), 'ssh-ed25519 synthetic');
    for (const transport of ['tailnet', 'gateway'] as const) {
      const row = { ...offer, offerId: offer.id, host: 'spot-sim-worker', market: 'spot', state: 'launching', stage: 'test', roles: ['test'], transport, instanceId: 'i-12345678' } as unknown as SpotWorker;
      const args = { ...offerArg(offer, policy, 1), ...transportArgs(policy, row), sshKey: join(home, 'key'), meshPeers: [] };
      rmSync(join(home, 'boot'), { force: true });
      const r = spawnSync('bash', ['scripts/res/spot-actuator.sh', 'launch', 'spot-sim-worker', JSON.stringify(args)], { cwd: ROOT, encoding: 'utf8', env: { ...process.env, HOME: home, ELANOUS_CLOUD_CLI_DIR: home } });
      expect([transport, r.status, r.status ? r.stderr : '']).toEqual([transport, 0, '']);
      expect([transport, readFileSync(join(home, 'boot'), 'utf8').includes("hq='100.64.0.9:7841'")]).toEqual([transport, transport === 'tailnet']);
    }
  } finally { if (was === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = was; resetOpsValuesMemo(); }
}, 60_000);

test('the spot firewall opens the one relay address before it closes the private ranges', () => {
  const render = (hqRelay?: string) => spawnSync('bash', ['-c', `die() { echo "$2" >&2; exit "$1"; }; transport=tailnet; offer=$OFFER; source scripts/res/spot-egress.sh; spot_egress`], { cwd: ROOT, encoding: 'utf8',
    env: { ...process.env, OFFER: JSON.stringify({ transport: 'tailnet', relay: 'https://relay.sim.invalid', egress: { github: ['git.sim.invalid'], packages: ['pkg.sim.invalid'], derp: ['derp.sim.invalid'], gcs: [] }, ...(hqRelay ? { hqRelay } : {}) }) } });
  const rules = (hq?: string) => { const r = render(hq); expect(r.status).toBe(0); return r.stdout; };
  const line = "hq='100.64.0.9:7841'", rule = 'ip daddr ${hq%:*} tcp dport ${hq#*:} accept';
  expect(rules('100.64.0.9:7841')).toContain(line);
  expect(rules()).toContain("hq=''");
  expect(rules()).toContain(rule);
  expect(rules().indexOf(rule)).toBeLessThan(rules().indexOf('100.64.0.0/10'));
  for (const bad of ['10.0.0.1:7841', "100.64.0.9:7841'; id", '0.0.0.0:1']) expect(render(bad).status).not.toBe(0);
});
