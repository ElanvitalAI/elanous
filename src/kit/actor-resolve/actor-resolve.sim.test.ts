// actor-resolve sim — ACTOR-RESOLVE slice 1 on fixtures and a temp state root (no wall time · no network).
//   POLICY    the repo policy parses · the ledger path comes from signal-receptors.yaml (one source)
//   SCHEMA    a capabilities block validates · a missing door list / unknown field is refused · the agent.yaml lint carries it
//   MATCH     «착지 30/h» ranks TRAIN-MANAGER first · equal fit → more slack wins · stale ranks lower · down is excluded ·
//             requested doors are a hard constraint · unmeasured vitals are not green
//   GAP       no elan for «반도체 국면 판단» → one role-gap row on the signal ledger, routed GENESIS ⊕ OP, once per role·goal·day ·
//             the genesis route reads it through readPerception (same pheromone) · every fitting elan down → all-down
//   REPO      every declared block in graphs/loop-agents validates · elans without the block are listed, never crashed
import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { appendGenesisRequest, genesisRequestRow, loadActorResolvePolicy, loadElanCaps, parseCapabilities, resolveActor, type ElanCaps, type Vital } from './index.js';
import { loadPolicy as loadSignalPolicy, readPerception } from '../signal-receptors/index.js';
import { lintAgentYaml } from '../../loop-agent/v3/agent-yaml.js';

const REPO = resolve(import.meta.dir, '../../..');
const P = loadActorResolvePolicy();
const T0 = new Date('2026-12-09T11:00:00.000Z');
const elan = (address: string, caps: Array<Record<string, string[]>>): ElanCaps => ({ id: address.toLowerCase(), address, file: `${address}.yaml`, capabilities: parseCapabilities(caps).caps });
const ELANS: ElanCaps[] = [
  elan('TRAIN-MANAGER', [{ verbs: ['land', 'pin', 'park'], domains: ['land.train', 'pr.ready'], doors: ['land.park', 'land.pin'], kpis: ['lands_per_hour', 'hot_file_churn_refusals'] }]),
  elan('GATE-DESK', [{ verbs: ['gate', 'scale-request'], domains: ['pregate', 'land.train'], doors: ['gate.request'], kpis: ['pregate_waiting', 'lands_per_hour'] }]),
  elan('REVIEW-LOOP', [{ verbs: ['review', 'triage'], domains: ['review'], doors: ['self.review'], kpis: ['review_waiting'] }]),
  elan('DSP', [{ verbs: ['assign', 'requeue'], domains: ['hands', 'cells'], doors: ['work.next'], kpis: ['idle_hands_with_ready_cells', 'lands_per_hour'] }]),
  elan('GUARDIAN', [{ verbs: ['scale', 'route-away', 'sanitize'], domains: ['hosts', 'slots'], doors: ['resource.scale'], kpis: ['host_load_per_cpu', 'review_slot_wait_p50'] }]),
  elan('TC', [{ verbs: ['prescribe'], domains: ['cells', 'organs'], doors: ['organ.rx'], kpis: ['organ_contract_breaches'] }]),
];
const vitals = (m: Record<string, Partial<Vital>>) => (a: string): Vital => ({ health: 'ok', load: 0.5, ...m[a] });

describe('POLICY', () => {
  test('repo policy parses · ledger from the signal policy', () => {
    expect(P.ledger).toBe(loadSignalPolicy(join(REPO, 'graphs/policies/signal-receptors.yaml')).ledger);
    expect(P.genesis.route).toBe('GENESIS');
  });
});

describe('SCHEMA', () => {
  test('a full block validates', () => {
    expect(parseCapabilities([{ verbs: ['land'], domains: ['land.train'], doors: ['land.park'], kpis: ['lands_per_hour'] }]).errors).toEqual([]);
  });
  test('missing doors · unknown field · non-token are refused', () => {
    const e = parseCapabilities([{ verbs: ['land'], domains: ['x'], kpis: ['k'], skills: ['y'] }, { verbs: ['two words'], domains: ['d'], doors: ['x'], kpis: ['k'] }]).errors;
    expect(e).toContain('capabilities[0].doors: at least one');
    expect(e.some(x => x.includes('[0].skills: unknown field'))).toBe(true);
    expect(e.some(x => x.includes('[1].verbs: tokens only'))).toBe(true);
    expect(parseCapabilities([]).errors.length).toBe(1);
  });
  test('only complete valid entries can be used for recruitment', () => {
    const good = { verbs: ['land'], domains: ['train'], doors: ['land.park'], kpis: ['lands_per_hour'] };
    const parsed = parseCapabilities([{ ...good, doors: [] }, { ...good, extra: ['x'] }, { ...good, verbs: ['two words'] }, good]);
    expect(parsed.errors).toHaveLength(3);
    expect(parsed.caps).toEqual([good]);
  });
  test('the agent.yaml lint knows the key and carries the block errors', () => {
    const dir = join(REPO, 'graphs/loop-agents/review-loop');
    const text = readFileSync(join(dir, 'agent.yaml'), 'utf8').replace(/\ncapabilities:[\s\S]*?(?=\n[a-z_]+:|$)/u, '');
    const good = lintAgentYaml(`${text}\ncapabilities:\n  - { verbs: [review], domains: [review], doors: [self.review], kpis: [review_waiting] }\n`, dir);
    expect(good.warnings.some(w => w.startsWith('capabilities:'))).toBe(false);
    expect(good.errors.some(w => w.startsWith('capabilities'))).toBe(false);
    const bad = lintAgentYaml(`${text}\ncapabilities:\n  - { verbs: [review], domains: [review], kpis: [review_waiting] }\n`, dir);
    expect(bad.errors).toContain('capabilities[0].doors: at least one');
  });
});

describe('MATCH', () => {
  const land = { role: 'land-throughput', goal: '착지 30/h', kpis: ['lands_per_hour'], verbs: ['land'], domains: ['land.train'] };
  test('«착지 30/h» → TRAIN-MANAGER first · partial fits below min are not candidates', () => {
    const r = resolveActor(land, ELANS, vitals({}), P);
    expect(r.gap).toBeNull();
    expect(r.candidates[0]!.address).toBe('TRAIN-MANAGER');
    expect(r.candidates[0]!.fit).toBe(1);
    expect(r.candidates.map(c => c.address)).toEqual(['TRAIN-MANAGER', 'GATE-DESK']);   // DSP fit 0.4 < 0.5
  });
  test('equal fit → more slack wins · stale ranks lower · unmeasured is not green', () => {
    const q = { role: 'land-kpi', goal: '착지 30/h', kpis: ['lands_per_hour'] };
    expect(resolveActor(q, ELANS, vitals({ 'TRAIN-MANAGER': { load: 0.9 }, 'GATE-DESK': { load: 0.1 }, DSP: { load: 0.5 } }), P).candidates[0]!.address).toBe('GATE-DESK');
    expect(resolveActor(q, ELANS, vitals({ 'GATE-DESK': { health: 'stale' }, DSP: { health: 'stale' } }), P).candidates[0]!.address).toBe('TRAIN-MANAGER');
    const un = resolveActor(q, ELANS, vitals({ 'TRAIN-MANAGER': { health: null, load: null } }), P).candidates;
    expect(un.at(-1)!.address).toBe('TRAIN-MANAGER');
  });
  test('down is excluded and named', () => {
    const r = resolveActor(land, ELANS, vitals({ 'TRAIN-MANAGER': { health: 'down' } }), P);
    expect(r.candidates.map(c => c.address)).toEqual(['GATE-DESK']);
    expect(r.excluded).toEqual(['TRAIN-MANAGER']);
  });
  test('requested doors are a hard constraint', () => {
    const r = resolveActor({ ...land, doors: ['land.pin'] }, ELANS, vitals({}), P);
    expect(r.candidates.map(c => c.address)).toEqual(['TRAIN-MANAGER']);
  });
});

describe('GAP → genesis request on the signal ledger', () => {
  const regime = { role: 'regime-judge', goal: '반도체 국면 변화 대응', verbs: ['judge-regime'], domains: ['market.semis'], kpis: ['regime_call_lead_time'] };
  test('no capability → one role-gap row routed GENESIS ⊕ OP, once per role·goal·day · readable as perception', () => {
    const r = resolveActor(regime, ELANS, vitals({}), P);
    expect(r.candidates).toEqual([]);
    expect(r.gap).toEqual({ reason: 'no-capability', nearest: null });
    const root = mkdtempSync(join(tmpdir(), 'actor-resolve-'));
    const row = genesisRequestRow(r, T0, P);
    expect(row.routes).toEqual(['GENESIS', 'OP']);
    expect(row.request.role).toBe('regime-judge');
    expect(appendGenesisRequest(root, row, P)).toBe(true);
    expect(appendGenesisRequest(root, genesisRequestRow(r, new Date(T0.getTime() + 3_600_000), P), P)).toBe(false);
    expect(appendGenesisRequest(root, genesisRequestRow(r, new Date(T0.getTime() + 86_400_000), P), P)).toBe(true);
    const sig = loadSignalPolicy(join(REPO, 'graphs/policies/signal-receptors.yaml'));
    const seen = readPerception({ stateRoot: root, policy: sig, route: 'GENESIS', now: new Date(T0.getTime() + 86_400_000 + 60_000), sinceMin: 2880 }).signals;
    expect(seen.map(s => [s.topic, s.entity, s.key.slice(-10)])).toEqual([['role-gap', 'regime-judge', '2026-12-09'], ['role-gap', 'regime-judge', '2026-12-10']]);
  });
  test('a torn ledger tail does not swallow the first genesis row and retry does not duplicate it', () => {
    const root = mkdtempSync(join(tmpdir(), 'actor-resolve-torn-'));
    const path = join(root, P.ledger);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, '{\"t\":\"signal\"');
    const row = genesisRequestRow(resolveActor(regime, ELANS, vitals({}), P), T0, P);
    expect(appendGenesisRequest(root, row, P)).toBe(true);
    expect(readFileSync(path, 'utf8').split('\n').slice(-2)[0]).toBe(JSON.stringify(row));
    expect(appendGenesisRequest(root, row, P)).toBe(false);
  });
  test('two processes and a restart preserve one genesis request', async () => {
    const root = mkdtempSync(join(tmpdir(), 'actor-resolve-race-'));
    const script = join(root, 'request.ts');
    const moduleUrl = new URL('./index.ts', import.meta.url).href;
    writeFileSync(script, `import { appendGenesisRequest, genesisRequestRow, loadActorResolvePolicy, resolveActor } from ${JSON.stringify(moduleUrl)};\n` +
      `const p = loadActorResolvePolicy(); const r = resolveActor({ role: 'regime-judge', goal: 'semis' }, [], () => ({ health: null, load: null }), p);\n` +
      `appendGenesisRequest(process.argv[2], genesisRequestRow(r, new Date('2026-12-09T11:00:00Z'), p), p);\n`);
    const start = () => Bun.spawn([process.execPath, script, root], { stdout: 'pipe', stderr: 'pipe' });
    const a = start(); const b = start();
    expect(await Promise.all([a.exited, b.exited])).toEqual([0, 0]);
    expect(await start().exited).toBe(0);
    const rows = readFileSync(join(root, P.ledger), 'utf8').trim().split('\n');
    expect(rows).toHaveLength(1);
    expect((JSON.parse(rows[0]!) as { request: { role: string } }).request.role).toBe('regime-judge');
  });
  test('every fitting elan down → all-down gap naming the nearest', () => {
    const r = resolveActor({ role: 'review', goal: 'review 0 wait', kpis: ['review_waiting'] }, ELANS, vitals({ 'REVIEW-LOOP': { health: 'down' } }), P);
    expect(r.gap).toEqual({ reason: 'all-down', nearest: { address: 'REVIEW-LOOP', fit: 1 } });
    expect(genesisRequestRow(r, T0, P).change).toContain('all-down');
  });
  test('no gap → no request', () => {
    expect(() => genesisRequestRow(resolveActor({ role: 'r', goal: 'g', kpis: ['review_waiting'] }, ELANS, vitals({}), P), T0, P)).toThrow('no gap');
  });
});

describe('REPO', () => {
  test('every declared block validates · undeclared elans are listed, not crashed', () => {
    const c = loadElanCaps(join(REPO, P.agentsRoot));
    expect(c.errors).toEqual([]);
    expect(c.undeclared.length + c.elans.length).toBeGreaterThan(5);
  });
});
