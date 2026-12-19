// GUARDIAN-TO-ELAN sim scenes — the guardian's neuron (graphs/loop-agents/guardian/agent.yaml subs[neuron].fire) on the shared
// fire kit. Every scene runs the shipped YAML spec in a temp state root with synthetic or replayed events; expectations are
// independent literals (scene targets from the design: fire inside 5 min · no fire on sparse signs · one fire per refractory ·
// apex chain order · deterministic rung only past the cap · real 12-03 01:00–04:00 KST ledger replay).
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { appendFileSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { guardianDef, resetGuardianDef } from '../../guardian-agent/def.js';
import { fireReceiptsPath, judgeFires, readFireState, fireStatePath, runFire, type FireRow, type FireSpec } from './index.js';
import { agentVoiceLlm, parseLoopVoice, voiceStepSelect } from '../../loop-agent/role-llm.js';
import { DEFAULT_LLM } from '../resource-facts/defaults.js';

const REPO = join(import.meta.dir, '../../..');
let root = '';
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'fire-sim-')); resetGuardianDef(); });
afterEach(() => { rmSync(root, { recursive: true, force: true }); });

const neuron = (): FireSpec => {
  const def = guardianDef({ fresh: true });
  expect(def.source).toBe('agent.yaml');
  const s = def.subs.find(x => x.id === 'neuron');
  expect(s?.kind).toBe('fire');
  return s!.fire!;
};
const T0 = Date.parse('2026-12-03T01:00:00.000Z');
const at = (min: number) => new Date(T0 + min * 60_000);
const desk = (line: Record<string, unknown>) => { mkdirSync(join(root, 'gate-desk'), { recursive: true }); appendFileSync(join(root, 'gate-desk', 'events.jsonl'), `${JSON.stringify(line)}\n`); };

interface World { hosts: Record<string, number>; routeOk: boolean; laneHosts?: FireRow[] | null }
function harness(spec: FireSpec, w: World) {
  const posts: Array<{ key: string; to: string; body: string }> = []; const acts: Array<{ port: string; key: string; at: string }> = [];
  const tick = (now: Date) => runFire(spec, {
    stateRoot: root, agent: 'guardian', sub: 'neuron', now,
    rows: (kind): FireRow[] | null => (kind === 'lane-host' ? (w.laneHosts === undefined ? [] : w.laneHosts) : kind === 'spot-worker' ? [] : kind === 'host' ? Object.entries(w.hosts).map(([id, ratio]) => ({ id, facts: { ratio } })) : null),
    act: (port, t) => { acts.push({ port, key: t.key, at: now.toISOString() }); const ok = port !== 'route-away' || w.routeOk; return { ok, line: ok ? `${port} done` : 'no other host to route to' }; },
    post: (key, to, body) => { posts.push({ key, to, body }); return posts.length; },
  });
  return { posts, acts, tick };
}
const receipts = () => (existsSync(fireReceiptsPath(root, 'guardian')) ? readFileSync(fireReceiptsPath(root, 'guardian'), 'utf8').trim().split('\n').map(l => JSON.parse(l) as Record<string, unknown>) : []);
const fires = () => receipts().filter(r => r.threshold !== undefined);

describe('guardian neuron (kit/fire) — sim scenes', () => {
  test('(a) S1 one host overloaded ⊕ timeouts → fires inside 5 min · host-overload · route-away · OP mail 0', () => {
    const spec = neuron(); const h = harness(spec, { hosts: { 'host-a': 3.2, 'host-b': 0.2 }, routeOk: true });
    desk({ at: at(1).toISOString(), ev: 'lost', key: 'j1', why: 'past timeout 15m + grace', host: 'host-a' });
    desk({ at: at(2).toISOString(), ev: 'lost', key: 'j2', why: 'past timeout 15m + grace', host: 'host-a' });
    let firedAt = -1;
    for (let m = 0; m <= 5; m++) { const r = h.tick(at(m)); if (r.fired.length && firedAt < 0) firedAt = m; }
    expect(firedAt).toBeGreaterThanOrEqual(0);
    expect(firedAt).toBeLessThanOrEqual(5);
    const f = fires();
    expect(f.map(x => [x.comp, x.cause])).toEqual([['host:host-a', 'host-overload']]);
    expect(h.acts.map(a => [a.port, a.key])).toEqual([['route-away', 'host-a']]);
    expect(h.posts.filter(p => p.to === 'OP')).toHaveLength(0);
    expect(receipts().some(r => r.action === 'route-away' && typeof r.undo === 'string' && (r.undo as string).length > 0)).toBe(true);
  });

  test('(b) sparse signs (one timeout per 20 min, no load) → no fire (decay)', () => {
    const spec = neuron(); const h = harness(spec, { hosts: { 'host-a': 0.4 }, routeOk: true });
    for (let m = 0; m <= 180; m++) {
      if (m % 20 === 5) desk({ at: at(m).toISOString(), ev: 'lost', key: `j${m}`, why: 'past timeout 15m + grace', host: 'host-a' });
      h.tick(at(m));
    }
    expect(fires()).toHaveLength(0);
    expect(h.acts).toHaveLength(0);
    expect(h.posts).toHaveLength(0);
  });

  test('(c) S8 load flapping at the edge for 90 min → one fire per 30 min at most (refractory)', () => {
    const spec = neuron(); const w = { hosts: { 'host-a': 0.9 }, routeOk: true }; const h = harness(spec, w);
    for (let m = 0; m < 90; m++) { w.hosts['host-a'] = m % 2 === 0 ? 1.1 : 0.9; h.tick(at(m)); }
    const times = fires().map(r => Date.parse(String(r.at)));
    expect(times.length).toBeGreaterThanOrEqual(1);
    expect(times.length).toBeLessThanOrEqual(3);
    for (let i = 1; i < times.length; i++) expect(times[i]! - times[i - 1]!).toBeGreaterThanOrEqual(30 * 60_000);
  });

  test('(d) S7 apex-judge order = the shipped grade row · codex window full → Grok first · every step blocked → rung 1 only ⊕ one OP card', async () => {
    const uses = parse(readFileSync(join(REPO, 'graphs/policies/llm/uses.yaml'), 'utf8')) as { uses: Record<string, unknown> };
    const policy = parseLoopVoice(uses.uses['loop-voice']);
    // Resolve the grade from the shipped, parsed guardian manifest, not a synthetic card.
    const declaredGrade = neuron().brain?.grade;
    expect(declaredGrade).toBe('apex');
    const { chain, grade } = agentVoiceLlm(
      { id: 'guardian', voice: { role: 'coordinator', model: declaredGrade! } },
      { site: 'test:guardian-s7', declaredModelOnly: true, purpose: 'brain' },
      undefined, policy, DEFAULT_LLM.routes,
    );
    expect(grade).toBe('apex-judge');
    // BRAIN-APEX-DROP-SOL (대표 12-19): the chain is the shipped grade row (uses.yaml loop-voice.grades.apex-judge) — no route literals.
    expect(chain.map(c => c.id)).toEqual((policy.grades['apex-judge'] ?? []).map(s => s.replace(/^route:/, '').split('@')[0]!));
    const full = { levels: { default: 'L3', team: 'L3', third: 'L3' }, at: at(0).toISOString() };
    const levels = ['L0', 'L1', 'L2', 'L3', 'L4'];
    const firstOk = chain.find(c => voiceStepSelect(c, policy.condition, full, at(1).getTime(), levels).ok);
    expect(firstOk?.id).toBe('grok');
    const open = { levels: { default: 'L1', team: 'L1', third: 'L1' }, at: at(0).toISOString() };
    expect(chain.find(c => voiceStepSelect(c, policy.condition, open, at(1).getTime(), levels).ok)?.id).toBe(chain[0]!.id);

    const spec = neuron(); const h = harness(spec, { hosts: { 'host-a': 3.0, 'host-b': 0.1 }, routeOk: true });
    for (let m = 0; m <= 4; m++) h.tick(at(m));
    expect(fires()).toHaveLength(1);
    const blocked = await judgeFires(spec, { stateRoot: root, agent: 'guardian', sub: 'neuron', now: at(4), existence: '연방의 몸을 지킨다', kpiTree: '- host_load_per_cpu 1', llm: { complete: async () => { throw new Error('every apex step skipped'); } } });
    expect(blocked).toEqual({ judged: 0, blocked: 1, invalid: 0 });
    h.tick(at(5)); h.tick(at(6));
    const op = h.posts.filter(p => p.to === 'OP');
    expect(op).toHaveLength(1);
    expect(op[0]!.body).toContain('판단 기관 막힘');
    expect(h.acts.map(a => a.port)).toEqual(['route-away']);
  });

  test('(d2) the brain picks only inside the table — a valid pick drives the next rung · a free action is refused', async () => {
    const spec = neuron(); const h = harness(spec, { hosts: { 'host-a': 3.0, 'host-b': 0.1 }, routeOk: true });
    for (let m = 0; m <= 4; m++) h.tick(at(m));
    let prompt = '';
    const r = await judgeFires(spec, { stateRoot: root, agent: 'guardian', sub: 'neuron', now: at(4), existence: '연방의 몸을 지킨다 · 결정은 내가', kpiTree: '- host_load_per_cpu 1',
      llm: { complete: async (system, user) => { prompt = `${system}\n${user}`; return { text: '{"cause":"host-overload","action":"vm-burst","why":"load stays"}', model: 'test/apex' }; } } });
    expect(r).toEqual({ judged: 1, blocked: 0, invalid: 0 });
    expect(prompt.indexOf('존재 이유')).toBe(3);
    for (let m = 5; m <= 16; m++) h.tick(at(m));
    expect(receipts().filter(x => x.action === 'vm-burst').map(x => x.by)).toEqual(['brain']);
    expect(receipts().some(x => x.action === 'input-cut')).toBe(false);

    rmSync(root, { recursive: true, force: true }); mkdirSync(root, { recursive: true });
    const h2 = harness(spec, { hosts: { 'host-a': 3.0, 'host-b': 0.1 }, routeOk: true });
    for (let m = 0; m <= 4; m++) h2.tick(at(m));
    const bad = await judgeFires(spec, { stateRoot: root, agent: 'guardian', sub: 'neuron', now: at(4), existence: 'x', kpiTree: 'x', llm: { complete: async () => ({ text: '{"cause":"host-overload","action":"pkill-everything"}' }) } });
    expect(bad).toEqual({ judged: 0, blocked: 0, invalid: 1 });
  });

  test('(e) fires past fires_per_day_max → no judge turn (deterministic rung 1 only)', async () => {
    const spec = { ...neuron(), brain: { grade: 'apex', firesPerDayMax: 1 } };
    const h = harness(spec, { hosts: { 'host-a': 3.0, 'host-b': 3.0, 'host-c': 0.1 }, routeOk: true });
    for (let m = 0; m <= 4; m++) h.tick(at(m));
    const st = readFireState(fireStatePath(root, 'guardian', 'neuron'));
    expect(st.fires.map(f => f.judge).sort()).toEqual(['over-budget', 'pending']);
    let calls = 0;
    await judgeFires(spec, { stateRoot: root, agent: 'guardian', sub: 'neuron', now: at(4), existence: 'x', kpiTree: 'x', llm: { complete: async () => { calls++; return { text: '{"cause":"host-overload","action":"input-cut"}' }; } } });
    expect(calls).toBe(1);
    expect(h.acts.map(a => a.port)).toEqual(['route-away', 'route-away']);
  });

  test('S4 input flood (desk busy / requeue surge) → input-flood · the input cut runs (port) and its line rides the COS digest · OP 0', () => {
    const spec = neuron(); const h = harness(spec, { hosts: { 'host-a': 0.3 }, routeOk: true });
    for (let m = 0; m <= 40; m++) {
      if (m < 6) for (let k = 0; k < 3; k++) desk({ at: new Date(at(m).getTime() + k * 1000).toISOString(), ev: k % 2 ? 'busy' : 'requeued', key: `q${m}-${k}`, host: 'host-a', why: 'busy' });
      h.tick(at(m));
    }
    expect(fires().map(f => [f.comp, f.cause])).toEqual([['gate:all', 'input-flood']]);
    expect(receipts().find(r => r.rung === 1)?.action).toBe('input-cut');
    expect(h.posts.filter(p => p.to === 'OP')).toHaveLength(0);
    const cos = h.posts.filter(p => p.to === 'COS');
    expect(cos).toHaveLength(1);
    expect(cos[0]!.body).toContain('input-cut');
  });

  test('pregate infrastructure requeue flood does not cut the test cap; it requests capacity', () => {
    const spec = neuron(); const h = harness(spec, { hosts: { 'host-a': 0.3 }, routeOk: true });
    for (let m = 0; m <= 40; m++) {
      if (m <= 6) for (let k = 0; k < 3; k++) desk({ at: new Date(at(m).getTime() + k * 1000).toISOString(), ev: 'requeued', key: `pregate-${m}-${k}`, host: 'host-a', why: 'infra host busy' });
      h.tick(at(m));
    }
    expect(fires().map(f => [f.comp, f.cause])).toEqual([['gate:all', 'requeue-flood']]);
    expect(h.acts.map(a => a.port)).not.toContain('input-cut');
    expect(receipts().some(r => r.action === 'input-cut')).toBe(false);
    expect(receipts().some(r => r.action === 'capacity-proposal')).toBe(true);
    expect(h.posts.some(p => p.to === 'COS' && p.body.includes('증설'))).toBe(true);
  });

  test('S5 the same red on every host → defect · defect-route · no route-away · no machine', () => {
    const spec = neuron(); const h = harness(spec, { hosts: { 'host-a': 0.3, 'host-b': 0.3, 'host-c': 0.3, 'host-d': 0.3 }, routeOk: true });
    const hosts = ['host-a', 'host-b', 'host-c', 'host-d'];
    for (let m = 0; m <= 12; m++) {
      if (m < 8) desk({ at: at(m).toISOString(), ev: 'failed', key: `r${m}`, rc: 1, why: 'no receipt (exit 1)', host: hosts[m % 4] });
      h.tick(at(m));
    }
    expect(fires().map(f => [f.comp, f.cause])).toEqual([['gate:all', 'defect']]);
    expect(h.acts).toHaveLength(0);
    expect(receipts().filter(r => r.action).map(r => r.action)).toEqual(['defect-route']);
  });

  test('S11 one machine (no other host) overloaded → route-away cannot act → climbs to input-cut at once · OP 0', () => {
    const spec = neuron(); const h = harness(spec, { hosts: { local: 2.5 }, routeOk: false });
    for (let m = 0; m <= 6; m++) h.tick(at(m));
    expect(receipts().filter(r => r.action).map(r => [r.action, r.ok])).toEqual([['route-away', false], ['input-cut', true]]);
    expect(h.posts.filter(p => p.to === 'OP')).toHaveLength(0);
  });

  test('S13 replay 12-03 01:00–04:00 KST (land-graph refusals ⊕ pregate RED receipts · host names anonymized: host-g · host-m · host-s) → fire before 01:30 · the 03:2x red host (host-m) rerouted', () => {
    const spec = neuron(); const h = harness(spec, { hosts: { 'host-m': 0.5, 'host-s': 0.5, 'host-g': 0.5 }, routeOk: true });
    mkdirSync(join(root, 'gate-desk'), { recursive: true }); mkdirSync(join(root, 'land-graph'), { recursive: true });
    copyFileSync(join(import.meta.dir, 'fixtures', 'replay-1203-0100-0400-pregate-red.jsonl'), join(root, 'gate-desk', 'events.jsonl'));
    copyFileSync(join(import.meta.dir, 'fixtures', 'replay-1203-0100-0400-land-ledger.jsonl'), join(root, 'land-graph', 'ledger.jsonl'));
    const start = Date.parse('2026-12-02T16:00:00.000Z');
    for (let m = 0; m <= 180; m++) h.tick(new Date(start + m * 60_000 + 59_000));
    const f = fires();
    expect(f.length).toBeGreaterThanOrEqual(1);
    expect(Date.parse(String(f[0]!.at))).toBeLessThan(Date.parse('2026-12-02T16:30:00.000Z'));
    expect(h.acts.some(a => a.port === 'route-away' && a.key === 'host-m')).toBe(true);
    expect(h.posts.filter(p => p.to === 'OP' && !p.body.includes('사다리 소진'))).toHaveLength(0);
  });

  test('S14 the ladder never ends in silence — still hot after every rung → exactly one OP card', () => {
    const spec = neuron(); const h = harness(spec, { hosts: { 'host-a': 3.0, 'host-b': 0.1 }, routeOk: true });
    for (let m = 0; m <= 40; m++) h.tick(at(m));
    expect(receipts().filter(r => r.action).map(r => r.action)).toEqual(['route-away', 'input-cut', 'vm-burst', 'fire-card']);
    expect(h.posts.filter(p => p.to === 'OP')).toHaveLength(1);
  });
});

test('December 13 replay: capacity loss fires first and invalid job inputs add no host potential', () => {
  const now = new Date('2026-12-13T15:58:00Z');
  for (let i = 0; i < 75; i++) desk({ at: now.toISOString(), ev: 'failed', host: 'host-a', why: 'Invalid PR facts job inputs' });
  const dir = join(root, 'gate-desk');
  writeFileSync(join(dir, 'capacity.jsonl'), [
    { at: '2026-12-13T15:48:00Z', type: 'request', lane: 'test-run', reason: { room: 23, oldestAgeMin: 10 } },
    { at: now.toISOString(), type: 'request', lane: 'test-run', reason: { room: 9, oldestAgeMin: 44 } },
  ].map(row => JSON.stringify(row)).join('\n'));
  const h = harness(neuron(), { hosts: {}, routeOk: false });
  const result = h.tick(now);
  expect(result.fired.find(f => f.comp === 'gate:all')).toMatchObject({ cause: 'capacity-loss', done: ['host-heal'] });
  expect(readFireState(fireStatePath(root, 'guardian', 'neuron')).comps['host:host-a']).toBeUndefined();
});

test('room drop measures quiet-lane snapshots and clears when the latest room recovers', () => {
  const spec = neuron();
  const h = harness(spec, { hosts: {}, routeOk: false });
  mkdirSync(join(root, 'gate-desk'), { recursive: true });
  const snapshot = (now: Date, room: number) => writeFileSync(join(root, 'gate-desk', 'last-scale.json'), JSON.stringify({
    at: now.toISOString(), lanes: [{ lane: 'test-run', room, oldestAgeMin: 0 }],
  }));
  snapshot(at(0), 23);
  expect(h.tick(at(0)).fired).toHaveLength(0);
  snapshot(at(2), 9);
  expect(h.tick(at(2)).fired[0]).toMatchObject({ cause: 'capacity-loss', done: ['host-heal'] });
  const next = at(2 + spec.recoverCheckMin);
  snapshot(next, 23);
  h.tick(next);
  expect(readFireState(fireStatePath(root, 'guardian', 'neuron')).fires[0]).toMatchObject({
    status: 'recovered', done: ['host-heal'], carded: false,
  });
});

test('capacity-loss host fire stays open while the same host is down', () => {
  const spec = neuron();
  const world: World = { hosts: { 'host-a': 8 }, routeOk: true, laneHosts: [{ id: 'host-a', facts: { health: 'down' } }] };
  const h = harness(spec, world);
  const hostFire = () => readFireState(fireStatePath(root, 'guardian', 'neuron')).fires.find(f => f.comp === 'host:host-a');
  for (let m = 0; m <= 4; m++) h.tick(at(m));
  expect(hostFire()).toMatchObject({ cause: 'capacity-loss', done: ['host-heal'] });
  world.hosts = {};
  h.tick(new Date(hostFire()!.checkAt));
  expect(hostFire()?.status).toBe('acting');
  world.laneHosts = [{ id: 'host-a', facts: { health: 'ready' } }];
  h.tick(new Date(hostFire()!.checkAt));
  expect(hostFire()?.status).toBe('recovered');
});

test.each(['ledger','snapshot'])('capacity-loss recovery waits for an unreadable %s', (source) => {
  const spec = neuron();
  const world: World = { hosts: {}, routeOk: false, laneHosts: [{ id: 'host-a', facts: { health: 'down' } }] };
  const h = harness(spec, world);
  mkdirSync(join(root, 'gate-desk'), { recursive: true });
  const path = join(root, 'gate-desk', 'last-scale.json');
  const snapshot = (now: Date) => writeFileSync(path, JSON.stringify({ at: now.toISOString(), lanes: [{ lane: 'test-run', room: 23, oldestAgeMin: 0 }] }));
  snapshot(at(0));
  h.tick(at(0));
  const check = at(spec.recoverCheckMin);
  world.laneHosts = source === 'ledger' ? null : [];
  if (source === 'snapshot') writeFileSync(path, '{broken}');
  else snapshot(check);
  h.tick(check);
  const gate = () => readFireState(fireStatePath(root, 'guardian', 'neuron')).fires.find(f => f.comp === 'gate:all');
  expect(gate()).toMatchObject({ status: 'acting', done: ['host-heal'] });
  expect(receipts().some(row => row.outcome === 'unobservable')).toBe(true);
  world.laneHosts = [];
  snapshot(at(spec.recoverCheckMin + 1));
  h.tick(at(spec.recoverCheckMin + 1));
  expect(gate()?.status).toBe('recovered');
});
