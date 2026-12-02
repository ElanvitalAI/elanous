// V5-RECEPTOR scenes (test universe · tmp state root · fixture sources as literals — expectations are independent literals, never
// read back from product constants). WORLD-GUIDE-VIA-NEXUS ⊕ LOOP-V5-RECEPTOR-AUTOWIRE: the guardian reads a world's sources
// through an adapter → the nexus serves one world model → the same Elan code posts signals → the receptors answer · an org
// change moves the owner on the next wake · no owner = held ⊕ one comm-gap incident · a single-PC world runs the same Elan code.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { issueWriterKey, signDesiredWrite } from '../guard.js';
import { loadIncidentPolicy, readIncidents, type IncidentIo, type IncidentNotice } from '../../../kit/incident/index.js';
import type { FederationTexts } from './adapters/federation.js';
import { nexusElanSignalPort, receptorTailLine, refreshWorldGuide, type ElanSignalPort } from './live.js';
import { respondSignal, listSignals, type SignalBoardIo } from './signals.js';
import { GuideStore, guideWritePayload } from './store.js';
import { resolveSignal, validateWorldModel } from './model.js';

const LIAISON = (o: { resourceA?: string | null; guardianAnswers?: string } = {}): string => `schema: liaison-map/1
actors:
  CROWN:         { kind: person, area: last word, answerable: true, sla_min: 240, up: null }
  OP:            { kind: seat, area: hq, answerable: true, sla_min: 15, up: CROWN }
  TC:            { kind: seat, area: tech, answerable: true, sla_min: 30, up: OP }
  COS:           { kind: loop, area: capacity, answerable: budget, sla_min: 10, up: OP }
  DSP:           { kind: loop, area: assign, answerable: budget, sla_min: 10, up: OP }
  GUARDIAN:      { kind: loop, area: resources, answerable: ${o.guardianAnswers ?? 'budget'}, sla_min: 5, up: OP }
  RES-PLANNER:   { kind: loop, area: resource plan, answerable: budget, sla_min: 15, up: GUARDIAN }
  RUN-DOCTOR:    { kind: loop, area: health, answerable: budget, sla_min: 30, up: OP }
  TRAIN-MANAGER: { kind: loop, area: landing, answerable: budget, sla_min: 15, up: TC }
  JUDGE-BUTLER:  { kind: loop, area: judge, answerable: budget, sla_min: 15, up: OP }
rnr:
  domains:
    머신 관리:
      kind: resource
${o.resourceA === null ? '' : `      A: ${o.resourceA ?? 'GUARDIAN'}\n`}      I: [DSP]
    손 정지:
      kind: stage
      A: RUN-DOCTOR
      C: [TC]
    착지:
      kind: stage
      A: TRAIN-MANAGER
      I: [JUDGE-BUTLER]
    판정:
      kind: stage
      A: JUDGE-BUTLER
`;
const ROUTING = `schema: decision-routing/1
tiers:
  auto: { due_min: 0 }
  delegated: { due_min: 30 }
  first_class: { due_min: 30 }
kinds:
  resource:      { tier: delegated, owner: GUARDIAN, domain: 머신 관리 }
  capacity-knob: { tier: auto, owner: COS }
  hand-health:   { tier: auto, owner: RUN-DOCTOR, domain: 손 정지 }
  land-slot:     { tier: delegated, owner: TRAIN-MANAGER, domain: 착지 }
  judge:         { tier: delegated, owner: JUDGE-BUTLER, domain: 판정 }
  budget-over:   { tier: first_class, owner: OP }
`;
const PIPELINE = `schema: pipeline-contract@1
order: [land, judge]
stages:
  land:  { A: TRAIN-MANAGER, kpi: { name: lands_per_hour }, exceptions: { capacity: COS }, output: { to: [JUDGE-BUTLER] } }
  judge: { A: JUDGE-BUTLER, kpi: { name: greens_per_hour } }
`;
const MAPPING = `schema: world-guide/1
federation:
  coordinator: OP
  signals:
    need.resource:     { decision_kind: resource }
    need.capacity:     { decision_kind: capacity-knob, pipeline_exception: capacity }
    health.stall:      { decision_kind: hand-health }
    pr.ready:          { decision_kind: land-slot, pipeline_stage: land }
    evidence.ready:    { decision_kind: judge, pipeline_stage: judge }
    proposal.over-cap: { decision_kind: budget-over }
    result.done:       { owner: '@parent', fallback_kind: capacity-knob }
freshness: { max_age_min: 30 }
`;
const FED = `version: 1
hosts:
  hostA: { ssh: hostA }
org:
  seats:
    OLD-SEAT: null
`;

let root: string; let clock: number; let sources: FederationTexts; let mails: IncidentNotice[]; let heard: { to: string; body: string }[];
const now = (): Date => new Date(clock);
const texts = (): FederationTexts => sources;
function boardIo(): SignalBoardIo {
  const { policy } = loadIncidentPolicy();
  if (!policy) throw new Error('incident policy must parse');
  const base: IncidentIo = { stateRoot: root, policy, notify: n => { mails.push(n); } };
  return { board: { ...base, domain: 'elan-signals' }, incidents: base, hear: (to, l) => { heard.push({ to, body: l.body }); } };
}
const refresh = (adapter: 'federation' | 'single-pc' = 'federation', singlePcFile?: string) =>
  refreshWorldGuide(root, { adapter, now, io: boardIo(), texts, ...(singlePcFile ? { singlePcFile } : {}) });
const port = (elan: string): ElanSignalPort => nexusElanSignalPort(root, elan, { now, io: boardIo() });

/** The ONE Elan behavior every scene runs — environment-blind: it never names a receiver. */
function elanWake(p: ElanSignalPort, ref: string, parent: string | null): Record<string, string> {
  const out: Record<string, string> = {};
  for (const kind of ['need.resource', 'need.capacity', 'health.stall', 'pr.ready', 'evidence.ready', 'proposal.over-cap', 'result.done'] as const) {
    const r = p.post({ kind, detail: `elan ${kind} ${ref}`, ref, ...(parent ? { parent } : {}) });
    out[kind] = r.outcome === 'held' ? 'HELD' : r.receptor.owner ?? 'NONE';
  }
  return out;
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'v5-receptor-'));
  issueWriterKey(root, 'GUARDIAN');
  clock = Date.parse('2026-12-03T00:00:00Z');
  sources = { liaison: LIAISON(), decisionRouting: ROUTING, pipeline: PIPELINE, federation: FED, mapping: MAPPING };
  mails = []; heard = [];
});
afterEach(() => { rmSync(root, { recursive: true, force: true }); });

describe('V5-RECEPTOR world guide via nexus', () => {
  test('V5-RECEPTOR-1 guardian reads the federation sources → the nexus serves owners for all 7 signal kinds', () => {
    const r = refresh();
    expect(r.ok).toBe(true);
    expect(r.version).toBe(1);
    expect(r.gaps).toEqual([]);
    const all = port('ELAN-A').receptors(undefined, { parent: 'ELAN-PARENT' });
    expect(all.map(x => `${x.kind}=${x.owner}`)).toEqual([
      'need.resource=GUARDIAN', 'need.capacity=COS', 'health.stall=RUN-DOCTOR', 'pr.ready=TRAIN-MANAGER',
      'evidence.ready=JUDGE-BUTLER', 'proposal.over-cap=OP', 'result.done=ELAN-PARENT',
    ]);
    expect(all.find(x => x.kind === 'need.resource')!.subscribers).toEqual(['DSP']);
    expect(all.find(x => x.kind === 'health.stall')!.subscribers).toEqual(['TC']);
    expect(all.find(x => x.kind === 'pr.ready')!.subscribers).toEqual(['JUDGE-BUTLER']);
    const g = port('ELAN-A').guide()!;
    expect(g.model.capsules.map(c => c.id)).toEqual(['local', 'ssh:hostA']);
    expect(g.model.contracts[0]!.stages.map(s => `${s.id}:${s.owner}`)).toEqual(['land:TRAIN-MANAGER', 'judge:JUDGE-BUTLER']);
    const snap = JSON.parse(readFileSync(join(root, 'loop-agents', 'guardian', 'world-guide.json'), 'utf8')) as { ageMin: number; version: number };
    expect(snap).toMatchObject({ ageMin: 0, version: 1 });
  });

  test('V5-RECEPTOR-2 one Elan posts 7 signals → owners woken · subscribers hear · receptors answer with their verb', () => {
    refresh();
    const p = port('ELAN-A');
    expect(elanWake(p, 'r1', null)).toEqual({ 'need.resource': 'GUARDIAN', 'need.capacity': 'COS', 'health.stall': 'RUN-DOCTOR', 'pr.ready': 'TRAIN-MANAGER',
      'evidence.ready': 'JUDGE-BUTLER', 'proposal.over-cap': 'OP', 'result.done': 'COS' });
    expect(mails.map(m => m.to).sort()).toEqual(['COS', 'COS', 'GUARDIAN', 'JUDGE-BUTLER', 'OP', 'RUN-DOCTOR', 'TRAIN-MANAGER']);
    expect(mails.filter(m => m.actionRequired).length).toBe(6);
    expect(heard.map(h => h.to).sort()).toEqual(['DSP', 'JUDGE-BUTLER', 'TC']);
    const io = boardIo();
    const answers: [string, string, string][] = [['need.resource', 'GUARDIAN', 'supplied'], ['need.capacity', 'COS', 'capacity.decided'],
      ['health.stall', 'RUN-DOCTOR', 'health.judged'], ['pr.ready', 'TRAIN-MANAGER', 'land.scheduled'], ['evidence.ready', 'JUDGE-BUTLER', 'judge.result'],
      ['proposal.over-cap', 'OP', 'proposal.decided'], ['result.done', 'COS', 'result.ack']];
    for (const [kind, by, verb] of answers) expect(respondSignal(io, `sig:${kind}:ELAN-A:r1`, { by, verb, detail: 'ok' }, now()).error).toBeUndefined();
    const mine = p.mine();
    expect(mine.length).toBe(7);
    expect(mine.every(r => r.state === 'answered')).toBe(true);
    expect(mine.map(r => r.response?.verb).sort()).toEqual(['capacity.decided', 'health.judged', 'judge.result', 'land.scheduled', 'proposal.decided', 'result.ack', 'supplied']);
  });

  test('V5-RECEPTOR-3 org change (rnr A of 머신 관리 → RES-PLANNER) → new guide version → the next wake goes to the new owner · old row keeps its owner', () => {
    refresh();
    expect(port('ELAN-A').post({ kind: 'need.resource', detail: 'a slot', ref: 'w1' }).receptor.owner).toBe('GUARDIAN');
    sources = { ...sources, liaison: LIAISON({ resourceA: 'RES-PLANNER' }) };
    clock += 5 * 60_000;
    const r = refresh();
    expect(r.version).toBe(2);
    expect(r.changed).toBe(true);
    expect(port('ELAN-A').post({ kind: 'need.resource', detail: 'a slot', ref: 'w2' }).receptor.owner).toBe('RES-PLANNER');
    const rows = listSignals(boardIo(), { kind: 'need.resource' });
    expect(rows.map(x => `${x.key}=${x.owner}`).sort()).toEqual(['sig:need.resource:ELAN-A:w1=GUARDIAN', 'sig:need.resource:ELAN-A:w2=RES-PLANNER']);
  });

  test('V5-RECEPTOR-4 an owner that does not answer (answerable false) → the signal climbs up to the first answering actor', () => {
    sources = { ...sources, liaison: LIAISON({ guardianAnswers: 'false' }) };
    refresh();
    const r = port('ELAN-A').post({ kind: 'need.resource', detail: 'a slot', ref: 'u1' });
    expect(r.receptor.owner).toBe('OP');
    expect(r.receptor.rerouted?.from).toBe('GUARDIAN');
  });

  test('V5-RECEPTOR-5 no owner → held ⊕ exactly one comm-gap incident to OP · owner restored → reposted · gap closed · nothing lost', () => {
    sources = { ...sources, liaison: LIAISON({ resourceA: null }) };
    expect(refresh().gaps).toEqual(['comm-gap:need.resource']);
    const a = port('ELAN-A').post({ kind: 'need.resource', detail: 'a slot', ref: 'h1' });
    const b = port('ELAN-B').post({ kind: 'need.resource', detail: 'a host', ref: 'h2' });
    expect([a.outcome, a.gap, b.outcome, b.gap]).toEqual(['held', 'opened', 'held', 'merged']);
    const gaps = readIncidents(boardIo().incidents).filter(i => i.key === 'comm-gap:need.resource' && i.state !== 'resolved');
    expect(gaps.length).toBe(1);
    expect(gaps[0]!.owner).toBe('OP');
    expect(mails.map(m => m.to)).toEqual(['OP']);
    expect(listSignals(boardIo(), { state: 'held' }).length).toBe(2);
    sources = { ...sources, liaison: LIAISON() };
    clock += 10 * 60_000;
    const r = refresh();
    expect(r.reposted.length).toBe(2);
    expect(listSignals(boardIo(), { state: 'held' }).length).toBe(0);
    expect(listSignals(boardIo(), { state: 'open' }).map(x => x.owner)).toEqual(['GUARDIAN', 'GUARDIAN']);
    expect(readIncidents(boardIo().incidents).filter(i => i.key === 'comm-gap:need.resource')[0]!.state).toBe('resolved');
  });

  test('V5-RECEPTOR-6 a single-PC world: the same Elan code runs · every need → the local supervisor · over-cap → the person', () => {
    const r = refresh('single-pc');
    expect(r.ok).toBe(true);
    expect(elanWake(port('ELAN-A'), 's1', null)).toEqual({ 'need.resource': 'LOCAL', 'need.capacity': 'LOCAL', 'health.stall': 'LOCAL', 'pr.ready': 'LOCAL',
      'evidence.ready': 'LOCAL', 'proposal.over-cap': 'USER', 'result.done': 'LOCAL' });
    expect(port('ELAN-A').guide()!.model.actors.map(a => `${a.id}:${a.class}`)).toEqual(['USER:person', 'LOCAL:agent']);
  });

  test('V5-RECEPTOR-7 unchanged sources = same version (freshness renewed) · only a GUARDIAN-signed write is accepted', () => {
    expect(refresh().version).toBe(1);
    clock += 25 * 60_000;
    const again = refresh();
    expect([again.version, again.changed]).toEqual([1, false]);
    const g = port('ELAN-A').guide()!;
    expect(g.ageMin).toBe(0);
    const s = new GuideStore(root, now);
    try {
      expect(() => s.put(g.model, { by: 'OP', signature: 'x' })).toThrow(/only GUARDIAN/);
      expect(() => s.put({ ...g.model, sourceHash: 'other' }, { by: 'GUARDIAN', signature: signDesiredWrite(root, 'GUARDIAN', guideWritePayload(g.model)) })).toThrow(/signature/);
    } finally { s.close(); }
  });

  test('V5-RECEPTOR-9 the model is checked before it is stored · a dead owner address is a gap, not a guess', () => {
    expect(validateWorldModel({ schema: 'world-model/1' }).length).toBeGreaterThan(0);
    refresh();
    const g = port('ELAN-A').guide()!;
    expect(validateWorldModel(g.model)).toEqual([]);
    const dead = { ...g.model, signals: { ...g.model.signals, 'need.resource': { owner: 'GONE', subscribers: [], basis: 'fixture' } } };
    const r = resolveSignal(dead, 'need.resource');
    expect([r.owner, r.gap?.key, r.gap?.coordinator]).toEqual([null, 'comm-gap:need.resource', 'OP']);
  });

  test('V5-RECEPTOR-12 no guide in the nexus yet → the minimal world: the parent (L0) owns every signal · local only · no parent = refused', () => {
    const p = port('ELAN-A');
    expect(p.guide()).toBeNull();
    expect(p.post({ kind: 'need.resource', detail: 'a slot', ref: 'm0' }).outcome).toBe('refused');
    const r = p.post({ kind: 'need.resource', detail: 'a slot', ref: 'm1', parent: 'PARENT-1' });
    expect([r.outcome, r.receptor.owner]).toEqual(['posted', 'PARENT-1']);
    expect(p.world('PARENT-1')!.capsules.map(c => c.id)).toEqual(['local']);
    expect(mails.map(m => m.to)).toEqual(['PARENT-1']);
  });

  test('V5-RECEPTOR-13 the Elan-facing modules carry no environment-specific address (ratchet)', () => {
    for (const f of ['model.ts', 'signals.ts']) {
      const text = readFileSync(join(import.meta.dir, f), 'utf8');
      expect(text.match(/\b(GUARDIAN|COS|RUN-DOCTOR|TRAIN-MANAGER|JUDGE-BUTLER|DSP|BRD|CROWN|OP)\b/gu) ?? []).toEqual([]);
    }
  });

  test('V5-RECEPTOR-8 only the owner answers · only the kind\'s verbs · the owner\'s tick tail shows its open signal', () => {
    refresh();
    port('ELAN-A').post({ kind: 'need.resource', detail: 'a slot', ref: 'x1' });
    const io = boardIo();
    expect(respondSignal(io, 'sig:need.resource:ELAN-A:x1', { by: 'DSP', verb: 'supplied', detail: '-' }, now()).error).toMatch(/only the owner/);
    expect(respondSignal(io, 'sig:need.resource:ELAN-A:x1', { by: 'GUARDIAN', verb: 'land.scheduled', detail: '-' }, now()).error).toMatch(/not a response/);
    const line = receptorTailLine('GUARDIAN', { stateRoot: root, io, declared: ['need.resource'] });
    expect(line).toContain('엘란 신호: 내 몫 1');
    expect(line).toContain('sig:need.resource:ELAN-A:x1');
    expect(receptorTailLine('DSP', { stateRoot: root, io, declared: [] })).toContain('구독 1');
  });
});
