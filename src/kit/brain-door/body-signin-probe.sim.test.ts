// BODY-SIGNIN-PROBE sim (12-06 실측: agy 로그인 = mshq 만 · msb1·minih·mbp «authentication required» · minim5 미설치 · claude = minim5
// «session expired») — the guardian's brain-supply graph was never registered, so the brain door had no sign-in fact for those hosts
// and placement could not see it. Scenes: offline hosts are not asked · a signed-out body on a host becomes a door fact · the door
// then never places that body there (another body thinks there; the same body still thinks on a host where it is signed in).
import { describe, expect, test } from 'bun:test';
import { readGraphFile } from '../../graph-v2/graph-document.js';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import type { BrainCandidate } from './door.js';
import { BrainDoor, type DoorIo } from './live.js';
import { parseRemoteProbe, reachableProbeHosts, runBrainSupplyNode, type SupplyPorts } from './supply-node.js';
import { liveRegisterSupervised, liveSupervisedGraphs } from '../supervised-graphs/index.js';
import { recordBrainObservation } from '../../resource-ledger/resource-ledger.js';
import { fileMemory } from '../../judge-butler/memory.js';
import { GUARDIAN_DEMOTERS, GUARDIAN_ID, GUARDIAN_SUPERVISOR, type GuardianPorts, type GuardianView } from '../../guardian-agent/body.js';
import { runResidentPulse, type PulseDeps } from '../../guardian-agent/pulse.js';
import { listTriggers, openTriggerRegistry } from '../../loops/trigger-registry.js';

const NOW = Date.parse('2026-12-06T05:00:00Z');
const AGY: BrainCandidate = { id: 'gemini-acp', provider: 'agy', accounts: [], billing: 'subscription', model: 'gemini', signin: 'agy' };
const CLAUDE: BrainCandidate = { id: 'claude-acp', provider: 'claude', accounts: [], billing: 'subscription', model: 'opus', signin: 'claude' };

describe('the brain-supply graph is the guardian\'s and asks only hosts that can answer', () => {
  test('agent.yaml supervises brain-supply (so the pulse registers it) and the graph names its owner back', () => {
    const agent = parse(readFileSync(new URL('../../../graphs/loop-agents/guardian/agent.yaml', import.meta.url), 'utf8')) as { supervises: Array<{ graph: string; file?: string }> };
    expect(agent.supervises.find(s => s.graph === 'brain-supply')?.file).toBe('ops/brain-supply.yaml');
    const g = readGraphFile(fileURLToPath(new URL('../../../graphs/ops/brain-supply.yaml', import.meta.url))) as { supervisors: Array<{ ref: string }>; loop: { owner: string } };
    expect(g.supervisors.map(s => s.ref)).toContain('loop:guardian@1');
    expect(g.loop.owner).toBe('GUARDIAN');
  });
  test('a tailnet-offline host is not asked · unknown presence keeps its turn', () => {
    const presence = (h: string) => (h.startsWith('spot-aws-1204') ? 'offline' : h === 'minih' ? 'unknown' : 'online') as 'online' | 'offline' | 'unknown';
    expect(reachableProbeHosts(['msb1', 'minih', 'spot-aws-12041758-imux', 'mbp'], presence)).toEqual(['msb1', 'minih', 'mbp']);
  });
});

test('unreadable remote probe responses are failures, not empty rows', () => {
  for (const value of [undefined, '', '{broken', 'null', '{}', '{"rows":null}', '{"rows":[null]}', '{"rows":[{"provider":"codex"}]}']) {
    expect(parseRemoteProbe(value)).toHaveProperty('error');
  }
  expect(parseRemoteProbe('{"rows":[]}')).toEqual({ rows: [] });
  const row = { provider: 'codex', signedIn: true, via: 'detection', ping: 'skipped', detail: null };
  expect(parseRemoteProbe(JSON.stringify({ rows: [row] }))).toEqual({ rows: [row] });
});

test('a throwing remote probe does not prevent the next host from being observed', async () => {
  const state = mkdtempSync(join(tmpdir(), 'brain-door-fail-'));
  const ledgerPath = join(state, 'resource-ledger.jsonl');
  const door = new BrainDoor({ ledgerPath, now: () => NOW, gradeSteps: () => [], append: f => recordBrainObservation(f, ledgerPath),
    buildFacts: () => ({ usage: [], caps: {}, defaultCapPct: 95, pace: {}, routerUses: {}, routerRoutes: {} }) });
  const ports: SupplyPorts = { door, host: 'hq', hosts: () => ['broken', 'healthy'], probeLocal: async () => [],
    probeRemote: host => { if (host === 'broken') throw new Error('transport failed'); return { rows: [{ provider: 'agy', signedIn: true, ping: 'skipped', detail: null }] }; } };
  const r = await runBrainSupplyNode('probe-hosts', {}, ports);
  expect(r.outcome).toBe('partial');
  expect(JSON.stringify(r.result)).toContain('transport failed');
  expect(readFileSync(ledgerPath, 'utf8')).toContain('healthy');
});

test('one host ledger failure does not prevent later hosts from being observed', async () => {
  const state = mkdtempSync(join(tmpdir(), 'brain-door-write-fail-'));
  const ledgerPath = join(state, 'resource-ledger.jsonl');
  const door = new BrainDoor({ ledgerPath, now: () => NOW, gradeSteps: () => [],
    append: f => { if (f.host === 'unwritable') throw new Error('ledger write failed'); recordBrainObservation(f, ledgerPath); },
    buildFacts: () => ({ usage: [], caps: {}, defaultCapPct: 95, pace: {}, routerUses: {}, routerRoutes: {} }) });
  const ports: SupplyPorts = { door, host: 'local', hosts: () => ['unwritable', 'reachable'], probeLocal: async () => [],
    probeRemote: () => ({ rows: [{ provider: 'agy', signedIn: true, ping: 'skipped', detail: null }] }) };
  try {
    const r = await runBrainSupplyNode('probe-hosts', {}, ports);
    expect(r.outcome).toBe('partial');
    expect(r.result).toMatchObject({ unreachable: 0, writeFailed: 1 });
    expect(JSON.stringify(r.result)).toContain('ledger write failed');
    expect(readFileSync(ledgerPath, 'utf8')).toContain('reachable');
  } finally { rmSync(state, { recursive: true, force: true }); }
});

describe('the guardian registers brain-supply through its own register door', () => {
  test('isolated state root: the supervised-graph pass lists brain-supply unregistered → register → a registry row', () => {
    const root = resolve(import.meta.dir, '../../..'); const state = mkdtempSync(join(tmpdir(), 'brain-supply-reg-'));
    const sup = [{ graph: 'brain-supply', file: 'ops/brain-supply.yaml' }];
    const before = liveSupervisedGraphs(root, state, sup as never) ?? [];
    const row = before.find(g => g.graph === 'brain-supply') as { graph: string; file?: string; path?: string } | undefined;
    expect(row).toBeDefined();
    const r = liveRegisterSupervised(root, state, 'graphs/ops/brain-supply.yaml');
    expect(r.ok).toBe(true); expect(r.line).toContain('brain-supply');
    expect(liveRegisterSupervised(root, state, 'graphs/ops/brain-supply.yaml').line).toContain('이미 등록');
  }, 60_000); // 출처: the register door loads the trigger CLI — 6–8 s measured under load 88 (12-06)
});

describe('the real guardian pulse registers brain-supply (isolated state root)', () => {
  test('one pulse with the live supervised-graph and register ports → a brain-supply row in the trigger registry', () => {
    const root = resolve(import.meta.dir, '../../..'); const state = mkdtempSync(join(tmpdir(), 'guardian-pulse-reg-'));
    const now = new Date(NOW);
    const memory = fileMemory(state, { agent: GUARDIAN_ID, supervisor: GUARDIAN_SUPERVISOR, demoters: GUARDIAN_DEMOTERS });
    const view: GuardianView = { now, probes: [], procs: new Map(), registry: new Map(), ready: { total: 0, p0: 0 }, hands: [] };
    const gports: GuardianPorts = { memory, kill: () => ({ killed: [], skipped: [] }), writeRoute: () => {}, post: () => 1, audit: () => {} };
    const d: PulseDeps = {
      stateRoot: state, now, memory, probes: () => [], fuelSnapshot: () => null, credentials: () => [], scanSecrets: () => [], refreshFuel: () => {},
      supervisors: () => [], post: () => 1, heavy: () => ({ view, ports: gports, close: () => {} }), beat: () => {},
      supervisedGraphs: (sup) => liveSupervisedGraphs(root, state, sup),
      registerGraph: (file) => liveRegisterSupervised(root, state, file),
    };
    runResidentPulse(d);
    const db = openTriggerRegistry(state);
    try { expect(listTriggers(db).map(r => r.graphId)).toContain('brain-supply'); } finally { db.close(); }
  }, 120_000); // 출처: one full pulse body plus the register door for every unregistered supervised graph — tens of seconds under load (12-06)
});

describe('a signed-out body becomes a door fact and is never placed there (real door · real ledger · remote CLI mocked)', () => {
  test('probe-hosts: msb1 agy «authentication required» · mshq agy signed in → the door places claude on msb1 and agy on mshq', async () => {
    const state = mkdtempSync(join(tmpdir(), 'brain-door-')); const ledgerPath = join(state, 'resource-ledger.jsonl');
    const io: DoorIo = { ledgerPath, now: () => NOW, gradeSteps: () => [], append: (f) => recordBrainObservation(f, ledgerPath),
      buildFacts: () => ({ usage: [], caps: {}, defaultCapPct: 95, pace: {}, routerUses: {}, routerRoutes: {} }) };
    const door = new BrainDoor(io);
    const rows: Record<string, Array<{ provider: string; signedIn: boolean | null; ping: string; detail: string | null }>> = {
      msb1: [{ provider: 'agy', signedIn: false, ping: 'skip', detail: 'Authentication required' }, { provider: 'claude', signedIn: true, ping: 'skip', detail: null }],
      mshq: [{ provider: 'agy', signedIn: true, ping: 'skip', detail: null }],
    };
    const ports: SupplyPorts = { door, host: 'hq-sim', hosts: () => ['msb1', 'mshq'], probeLocal: async () => [], probeRemote: (h) => ({ rows: rows[h] ?? [] }) };
    expect((await runBrainSupplyNode('probe-hosts', {}, ports)).outcome).toBe('ok');
    expect(readFileSync(ledgerPath, 'utf8')).toContain('"signedIn":false');   // the fact reached the real ledger
    const fresh = new BrainDoor(io);                                          // a consumer process reads the ledger
    const msb1 = fresh.ask({ role: 'elan', host: 'msb1', candidates: [AGY, CLAUDE] });
    expect(msb1.ok && msb1.id).toBe('claude-acp');
    const mshq = fresh.ask({ role: 'elan', host: 'mshq', candidates: [AGY, CLAUDE] });
    expect(mshq.ok && mshq.id).toBe('gemini-acp');
  });
  test('the survey writes the graph\'s done-when file (the register door requires one)', async () => {
    const state = mkdtempSync(join(tmpdir(), 'brain-door-')); const ledgerPath = join(state, 'resource-ledger.jsonl');
    const door = new BrainDoor({ ledgerPath, now: () => NOW, gradeSteps: () => [], append: (f) => recordBrainObservation(f, ledgerPath),
      buildFacts: () => ({ usage: [], caps: {}, defaultCapPct: 95, pace: {}, routerUses: {}, routerRoutes: {} }) });
    const written: unknown[] = [];
    const r = await runBrainSupplyNode('survey', {}, { door, host: 'hq-sim', hosts: () => ['msb1'], probeLocal: async () => [], probeRemote: () => ({ rows: [] }), writeSurvey: (x) => { written.push(x); } });
    expect(r.outcome).toBe('ok');
    expect(Object.keys(written[0] as object)).toEqual(['at', 'served', 'unserved', 'out', 'paidSuspects']);
  });
});
