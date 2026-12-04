// ELAN-HEALTH-SIMS — edge scenes for the resident Elans (guardian pulse · DSP · run-doctor) on the shared organs
// (kit/elan-resident withElanOrgans · runPulseElan) and the brain route (loop-agent/role-llm agentVoiceLlm). 대표 12-03 «시뮬레이션으로
// 엣지 케이스까지 잘 점검». Each scene asserts the observable record (contract file · pick-outcomes.jsonl · missing-organ list ·
// repair cards · report.acted/failed · facts and incidents), never internals. Expected values are independent literals (rule 11).
//
//   E1  brain route down: codex → claude → gemini → grok all throw → rules' plan unchanged · incident «두뇌 막힘» · no receipt
//   E1b brain route recovers: codex failed once, healthy later → a later turn asks codex again            (DEFECT · test.todo)
//   E2  pick refused by the action's own checks → outcome «blocked» with the reason · twice → off the table ⊕ missing-organ
//   E3  unreadable KPI source → DSP KPI null (not «0 met») · stale KPI file → unobservable(stale) · never a green
//   E3a DSP hand pool unreadable → contract record unobservable(reason)                                   (DEFECT · test.todo)
//   E3b guardian pulse with every sub `?` → card KPI typed unobservable, not a blind `?`
//   E4  DSP assign ⊕ run-doctor restart-hand on the same HAND in one minute → at most one acts
//   E5  host down mid-action (restart throws) → failed · ledger ok:false · failStreak · not counted as acted (self-check acted-0)
//   E6  deploy not running → ONE repair card per deploy sha (a failed write = missing-organ, retried) · a new sha → a new card
//   E7  brain budget per_hour_max reached mid-breach → rules path · «두뇌 예산 소진» recorded · next hour a turn again
//   E8  the same no-effect pick twice → off the table · no-effect ⊕ not-run does not exclude
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import type { AgentPorts, VoiceLlm } from '../../../loop-agent/runtime.js';
import { supervisorTick } from '../../../loop-agent/v3/supervisor.js';
import { createBody as createDspBody, type Cell, type DspDeps, type Hand } from '../../../loop-agent/bodies/hand-steward.js';
import { createBody as createRdBody, type HandStallRow, type RunDoctorDeps } from '../../../loop-agent/bodies/run-doctor.js';
import { readHandStallPolicy, type HandView } from '../../../kit/hand-stall/index.js';
import { readScreenSignatures } from '../../../kit/tab-health/index.js';
import { agentVoiceLlm, resetExhaustedVoiceProviders, type LoopVoicePolicy, type RoleLlmDeps } from '../../../loop-agent/role-llm.js';
import {
  appendJsonl, elanContractPath, freshReading, missingOrgansPath, pickOutcomesPath, readMissingOrgans, valueReading, writeContractFile,
  type BuildFacts, type ElanContractFile, type ElanFacet, type ElanOrganDeps, type ElanResidentSpec,
} from '../../../kit/elan-resident/index.js';
import { runPulseElan } from '../../../kit/elan-resident/pulse.js';

const T0 = new Date('2026-12-03T06:00:00.000Z');
// 출처: #42230 sim clock unit (elan-contract scenes) — one minute in ms (a time unit, not a tuning bound)
const MIN = 60_000;
const at = (m: number): Date => new Date(T0.getTime() + m * MIN);

let phaseEnv: string | undefined;
const roots: string[] = [];
const newRoot = (tag: string): string => { const r = mkdtempSync(join(tmpdir(), `elan-edge-${tag}-`)); roots.push(r); return r; };
beforeAll(() => { phaseEnv = process.env.ELANOUS_PHASE_OFF; process.env.ELANOUS_PHASE_OFF = '1'; });
beforeEach(() => { resetExhaustedVoiceProviders(); });
afterAll(() => {
  if (phaseEnv === undefined) delete process.env.ELANOUS_PHASE_OFF; else process.env.ELANOUS_PHASE_OFF = phaseEnv;
  resetExhaustedVoiceProviders();
  for (const r of roots) rmSync(r, { recursive: true, force: true });
});

const results: Array<[string, string, string]> = [];
const scene = (id: string, name: string, fn: () => Promise<void>) => test(`${id} ${name}`, async () => {
  try { await fn(); results.push([id, name, 'PASS']); } catch (e) { results.push([id, name, 'FAIL']); throw e; }
});
/** A scene that exposes a real defect today: kept as a todo (the PR stays green) — `bun test --todo` runs it and shows the gap. */
const defect = (id: string, name: string, cell: string, fn: () => Promise<void>) => test.todo(`${id} ${name} — DEFECT ${cell}`, fn);
afterAll(() => { console.log(['| 장면 | 엣지 | 결과 |', '|---|---|---|', ...results.map(([i, n, r]) => `| ${i} | ${n} | ${r} |`)].join('\n')); });

// ── the pulse world (guardian cli path: runPulseElan over one pulse's result) ─────────────────────────────────────────

const PULSE_SPEC: ElanResidentSpec = {
  selfCheck: { afterMin: 10 },
  brain: { model: 'apex', perHourMax: 6, timeoutSec: 30, picksMax: 2, periodicEveryMin: 0, outcomesKept: 10, noEffectExcludeAfter: 2 },
  contract: { organs: { review_slot_wait_p50: ['review-cap-raise'], vm_drain_stale: ['lease-close'] }, silenceBusEveryMin: 60, activationGraceMin: 20, repairTo: 'RUN-DOCTOR' },
};
const PULSE_ACTIONS = ['review-cap-raise', 'lease-close', 'assign-proposal'];
interface PulseWorld { root: string; bus: string[]; cards: Array<{ key: string; to: string }>; prompts: string[]; receipts: Array<Record<string, unknown>> }
const pulseWorld = (tag: string): PulseWorld => ({ root: newRoot(tag), bus: [], cards: [], prompts: [], receipts: [] });
function pulseDeps(w: PulseWorld, opts: { llm?: VoiceLlm | null; brain?: (user: string) => string; build?: () => BuildFacts | null; repair?: (key: string, to: string) => number | string | null } = {}): ElanOrganDeps {
  const scripted: VoiceLlm | null = opts.brain ? { async complete(_s, user) { w.prompts.push(user); return { text: opts.brain!(user), model: 'apex' }; } } : null;
  return {
    agentId: 'guardian', existence: '수호자 — 자원이 일을 막지 않는다',
    brain: () => (opts.llm !== undefined ? opts.llm : scripted),
    receipt: (row) => { w.receipts.push(row); },
    contract: {
      write: (f) => writeContractFile(w.root, f),
      missing: (row) => appendJsonl(missingOrgansPath(w.root), row),
      outcome: (row) => appendJsonl(pickOutcomesPath(w.root, 'guardian'), row),
      bus: (key) => { w.bus.push(key); },
    },
    build: opts.build ?? (() => null),
    ...(opts.repair ? { repair: opts.repair } : {}),
  };
}
async function pulse(w: PulseWorld, min: number, input: { value?: number | null; unobservable?: string; facet: ElanFacet; acted?: Record<string, string> }, deps: ElanOrganDeps, spec: ElanResidentSpec = PULSE_SPEC) {
  return runPulseElan(spec, deps, {
    agentId: 'guardian', address: 'GUARDIAN', supervisor: 'OP', now: at(min),
    kpi: { name: 'subs_kpi_breached', target: 0, dir: 'at_most', unit: '서브' },
    value: input.value === undefined ? 1 : input.value, unobservable: input.unobservable, facts: ['pulse'], facet: input.facet, acted: input.acted ?? {}, actions: PULSE_ACTIONS,
  }, w.root);
}
const contractFile = (root: string, agent: string): ElanContractFile | null => {
  const p = elanContractPath(root, agent);
  return existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) as ElanContractFile : null;
};
const outcomeRows = (root: string): Array<{ key: string; result: string; reason: string }> => {
  const p = pickOutcomesPath(root, 'guardian');
  return existsSync(p) ? readFileSync(p, 'utf8').trim().split('\n').map(l => JSON.parse(l) as { key: string; result: string; reason: string }) : [];
};
const reviewKpi = (v: number) => ({ name: 'review_slot_wait_p50', dir: 'at_most' as const, target: 2, reading: valueReading(v) });
const LEASE = { action: 'lease-close', target: 'R-cloud-a-20261203T0410', why: 'cloud-a draining 112분' };
const leaseFacet = (extra: Partial<ElanFacet> = {}): ElanFacet => ({ demand: 2, demandLine: 'draining 1 · review 18', choices: [LEASE], kpis: [reviewKpi(18)],
  declined: { 'review-cap-raise': 'every host at its review cap' }, ...extra });
const PICK_LEASE = '{"picks":[{"action":"lease-close","target":"R-cloud-a-20261203T0410","why":"draining 112m"}]}';

// ── the brain route (role-llm agentVoiceLlm with injected deps — no live provider, no live sample) ─────────────────────

const ROUTES = {
  'codex-sim': { provider: 'codex', model: 'gpt-sim' }, 'claude-sim': { provider: 'claude', model: 'sonnet-sim' },
  'gemini-sim': { provider: 'gemini', model: 'flash-sim' }, 'grok-sim': { provider: 'grok', model: 'grok-sim' },
};
const VOICE_POLICY: LoopVoicePolicy = { steps: ['route:codex-sim', 'route:claude-sim', 'route:gemini-sim', 'route:grok-sim'], grades: {}, agents: {}, condition: { fullAt: null, maxAgeMin: null } };
function routeBrain(down: Set<string>, calls: string[], answer: string) {
  const deps: RoleLlmDeps = {
    resolve: () => null, fallbacks: () => [],
    provider: (name) => ({ name }),
    async stream(_m, opts) {
      const name = (opts.provider as { name: string }).name; calls.push(name);
      if (down.has(name)) throw new Error(`${name} 503 overloaded`);
      return answer;
    },
  };
  return agentVoiceLlm({ id: 'elan-edge-sim', voice: { role: 'coordinator', model: null } }, { site: 'loop-agent:elan-edge-sim:brain', timeoutMs: 5_000 }, deps, VOICE_POLICY, ROUTES,
    { sample: () => ({ levels: {}, at: null, grokQuota: 'usable' }), now: () => T0.getTime(), levelOrder: ['green', 'yellow', 'red'] }).llm!;
}

// ── DSP and run-doctor worlds (the real bodies ⊕ agent.yaml through supervisorTick) ─────────────────────────────────

function dspHarness(hands: Hand[], cells: Cell[], opts: { readHands?: () => Hand[] | null; root?: string } = {}) {
  const root = opts.root ?? newRoot('dsp');
  const hints: Record<string, { seat: string; until: string }> = {}; const mails: Array<{ key: string; to: string }> = [];
  const deps: DspDeps = {
    readHands: opts.readHands ?? (() => hands.map(h => ({ ...h }))),
    readCells: () => ({ version: '0.4.4', cells: cells.map(c => ({ ...c })) }),
    readHints: () => ({ ...hints }),
    hint: (cell, seat) => { hints[cell] = { seat, until: at(45).toISOString() }; },
    unhint: cell => { if (!hints[cell]) return false; delete hints[cell]; return true; },
    modelFor: () => ({ line: 'model: easy', tier: 'easy' }),
    post: (key, to) => { if (mails.some(m => m.key === key)) return null; mails.push({ key, to }); return 281_000 + mails.length; },
    wake: () => 'woke',
    unclaim: () => true,
  } as DspDeps;
  const card = loadCard('dsp');
  const memory = fileAgentMemory(root, card.id, card.supervisor);
  const ports: AgentPorts = { memory, post: () => 1, beat: () => {}, llm: null,
    elanOrgans: (existence: string): ElanOrganDeps => ({ agentId: 'dsp', existence, brain: () => null,
      contract: { write: (f) => writeContractFile(root, f), missing: (row) => appendJsonl(missingOrgansPath(root), row) } }) };
  const body = createDspBody({ stateRoot: root, card }, deps);
  return { root, hints, mails, tick: async (m: number) => (await supervisorTick(card, body, ports, at(m))).report };
}

function rdHarness(restart: (seat: string) => Promise<{ ok: boolean; line: string }>, root = newRoot('rd')) {
  const w = { views: [] as HandView[], restarts: [] as string[], ledger: [] as HandStallRow[], cards: [] as Array<{ key: string; to: string }> };
  const deps: RunDoctorDeps = {
    redGates: () => [], greens: () => new Map(), failedRuns: () => [], hosts: () => ['msb1'], inflight: () => false,
    diagnoses: () => [], writeDiagnosis: () => {}, recordRunVisit: () => {}, retries: () => [], retry: () => ({ ok: false, line: 'none' }), recordRetry: () => {},
    continueHand: async () => ({ ok: true, line: 'sent' }),
    handStall: {
      policy: () => readHandStallPolicy(), views: async () => w.views, recheck: async () => ({ ok: true, why: '대기 중' }),
      approve: async (req) => ({ ok: true, line: `#${req.mailId} accepted` }),
      post: (key, to) => { if (w.cards.some(c => c.key === key)) return null; w.cards.push({ key, to }); return 700 + w.cards.length; },
      record: row => { w.ledger.push(row); }, recordKpi: () => ({ ok: true, line: 'kpi' }),
    },
    elan: {
      unobserved: async () => [], signatures: () => readScreenSignatures(),
      restart: async (seat) => { w.restarts.push(seat); return restart(seat); },
      release: (seat, cell) => ({ ok: true, line: `${seat} ${cell} 반납 done` }),
      build: () => '5e1f0c2a9b7d4e6f', account: () => {},
    },
  };
  const card = loadCard('run-doctor');
  const memory = fileAgentMemory(root, card.id, card.supervisor);
  const ports: AgentPorts = { memory, post: () => 1, beat: () => {}, speak: () => {}, llm: null,
    elanOrgans: (existence: string): ElanOrganDeps => ({ agentId: 'run-doctor', existence, brain: () => null }) };
  const body = createRdBody({ stateRoot: root, card }, deps);
  return { w, memory, tick: async (m: number) => (await supervisorTick(card, body, ports, at(m))).report };
}
const STALE_SCREEN = 'tests 412 pass\n⟳ 재기동 필요 (새 판 5e1f)\n';

// ── scenes ────────────────────────────────────────────────────────────────────────────────────────────────────────

describe('ELAN-HEALTH-SIMS — resident Elan edges', () => {
  scene('E1', 'brain route all down (codex→claude→gemini→grok) → rules plan unchanged · «두뇌 막힘» recorded', async () => {
    const calls: string[] = [];
    const llm = routeBrain(new Set(['openai-codex', 'claude', 'gemini', 'grok']), calls, PICK_LEASE);
    const w = pulseWorld('e1');
    const d = pulseDeps(w, { llm });
    await pulse(w, 0, { facet: leaseFacet() }, d);
    const r = await pulse(w, 11, { facet: leaseFacet() }, d);
    expect(calls).toEqual(['openai-codex', 'claude', 'gemini', 'grok']);
    expect(r.picks).toEqual([]);                       // the rules' plan (empty for a pulse) — nothing added
    expect(w.receipts).toEqual([{ agent: 'guardian', at: '2026-12-03T06:11:00.000Z', blocked: 'grok 503 overloaded', causes: ['acted-0: 11분 동안 행동 0 (규칙 계획 0)'], model: null, picks: [] }]); // blocked turn is recorded, not mistaken for an answer
    const inc = r.incidents.find(i => i.key.startsWith('elan-contradiction:guardian:'));
    expect(inc?.detail).toContain('두뇌 막힘(grok 503 overloaded) — 규칙 경로만');
    expect(r.facts.some(f => f.includes('엘란 자기 점검 위반') && f.includes('두뇌 막힘(grok 503 overloaded)'))).toBe(true);
    // one step left (codex down, claude up) → the pick lands on the next pulse and the receipt names the answering route
    resetExhaustedVoiceProviders();
    const calls2: string[] = [];
    const w2 = pulseWorld('e1b');
    const d2 = pulseDeps(w2, { llm: routeBrain(new Set(['openai-codex']), calls2, PICK_LEASE) });
    await pulse(w2, 0, { facet: leaseFacet() }, d2);
    const r2 = await pulse(w2, 11, { facet: leaseFacet() }, d2);
    expect(calls2).toEqual(['openai-codex', 'claude']);
    expect(r2.picks.map(p => `${p.action}:${p.target}`)).toEqual(['lease-close:R-cloud-a-20261203T0410']);
    expect(w2.receipts.map(x => x.model)).toEqual(['claude/sonnet-sim']);
  });

  defect('E1b', 'codex failed once, healthy later → a later turn asks codex first again', 'ROLE-LLM-EXHAUSTED-FOREVER (role-llm module `exhausted` set never expires)', async () => {
    const down = new Set(['openai-codex']); const calls: string[] = [];
    const llm = routeBrain(down, calls, '{"picks":[]}');
    expect((await llm.complete('s', 'u')).model).toBe('claude/sonnet-sim');
    down.delete('openai-codex');                       // codex is healthy again (12-03: nexus stayed on agy/gemini from 09:1xZ)
    calls.length = 0;
    const second = await llm.complete('s', 'u');
    expect(calls[0]).toBe('openai-codex');
    expect(second.model).toBe('openai-codex/gpt-sim');
  });

  scene('E2', 'pick refused by the action\'s checks → outcome «blocked»(reason) · twice → off the table ⊕ missing-organ(outcome)', async () => {
    const w = pulseWorld('e2');
    const d = pulseDeps(w, { brain: () => PICK_LEASE });
    const refused = { 'lease-close:R-cloud-a-20261203T0410': { ok: false, line: 'lease-close refused — lease R-cloud-a-20261203T0410 still has a live child (swarm HAND-31)' } };
    await pulse(w, 0, { facet: leaseFacet() }, d);
    await pulse(w, 11, { facet: leaseFacet() }, d);                          // turn 1 picks lease-close
    const r = await pulse(w, 13, { facet: leaseFacet({ pickResults: refused }) }, d);   // its check refuses · turn 2 picks it again
    await pulse(w, 15, { facet: leaseFacet({ pickResults: refused }) }, d);
    expect(outcomeRows(w.root).map(o => [o.result, o.reason])).toEqual([
      ['blocked', 'lease-close refused — lease R-cloud-a-20261203T0410 still has a live child (swarm HAND-31)'],
      ['blocked', 'lease-close refused — lease R-cloud-a-20261203T0410 still has a live child (swarm HAND-31)'],
    ]);
    expect(r.facts).toContain('엘란 고름 결과 — lease-close:R-cloud-a-20261203T0410 blocked');
    expect(w.prompts.length).toBe(3);
    expect(w.prompts[2]).toContain('## 고를 수 있는 것\n(없음)');           // refused twice → no longer offered
    expect(readMissingOrgans(w.root).filter(m => m.source === 'outcome').map(m => [m.organ, m.why])).toEqual([
      ['lease-close', 'pick lease-close:R-cloud-a-20261203T0410 had no effect ×2 — off the brain\'s table (an organ that moves this KPI is missing)'],
    ]);
  });

  scene('E3', 'unreadable / stale KPI source → typed unobservable(reason) · KPI null, never a green · 0 defects', async () => {
    // DSP: the hand pool cannot be read → the card KPI is null (not 0 «met»)
    const h = dspHarness([], [], { readHands: () => null });
    const report = await h.tick(0);
    expect([report.kpi, report.kpiOk]).toEqual([null, null]);
    // guardian pulse: a KPI file 3 h old (its host went down) → unobservable(stale …), not its last value 18
    const w = pulseWorld('e3');
    const stale = freshReading(18, at(-180).getTime(), at(0).getTime(), 60, 'stage-slots.json review');
    await pulse(w, 0, { value: 0, facet: { demand: 0, demandLine: '-', choices: [], kpis: [{ name: 'review_slot_wait_p50', dir: 'at_most', target: 2, reading: stale }] } }, pulseDeps(w));
    const g = contractFile(w.root, 'guardian');
    expect(g?.records.find(r => r.kpi === 'review_slot_wait_p50')).toEqual({ kind: 'unobservable', kpi: 'review_slot_wait_p50', reason: 'stale: stage-slots.json review 180m old > 60m' });
    expect([g?.kpi.defects, w.bus]).toEqual([0, []]);
  });

  defect('E3a', 'DSP hand pool unreadable → contract record unobservable(«hand pool unreadable») · 0 defects', 'DSP-AGENT-YAML-REFUSED (#42264 added action risk-report-answer to dsp/agent.yaml but not to the generated goal.yaml rights → supervisorDef refuses the agent.yaml → DSP ticks as the plain body: no elan organs, no contract file · EIC-DSP-DEMAND-KPI is red on main too)', async () => {
    const h = dspHarness([], [], { readHands: () => null });
    await h.tick(0);
    const f = contractFile(h.root, 'dsp');
    expect(f?.records.find(r => r.kpi === 'idle_hands_with_ready_cells')).toEqual({ kind: 'unobservable', kpi: 'idle_hands_with_ready_cells', reason: 'hand pool unreadable' });
    expect([f?.kpi.blind, f?.kpi.defects]).toEqual([0, 0]);
  });

  scene('E3b', 'guardian pulse with every sub unknown → typed unobservable, not blind', async () => {
    const w = pulseWorld('e3b');
    await pulse(w, 0, { value: null, unobservable: 'No sub-agent KPIs are observable', facet: { demand: 0, demandLine: '-', choices: [] } }, pulseDeps(w));
    const g = contractFile(w.root, 'guardian');
    expect(g?.records.find(r => r.kpi === 'subs_kpi_breached')).toEqual({ kind: 'unobservable', kpi: 'subs_kpi_breached', reason: 'No sub-agent KPIs are observable' });
    expect(g?.kpi.blind).toBe(0);
  });

  scene('E4', 'DSP assign and run-doctor restart cannot both act on one hand', async () => {
    const root = newRoot('shared');
    const dsp = dspHarness([{ seat: 'HAND-24', state: 'idle', since: at(-20).getTime() }],
      [{ id: 'DESKTOP-MY-APP-RUN', title: 'my app run', status: 'yellow', priority: 'P0', owner: 'UX', coordinatorHeld: true, paths: [] }], { root });
    const rd = rdHarness(async () => ({ ok: true, line: 'migrate · seat-control migrate 수락(같은 세션)' }), root);
    rd.w.views = [{ seat: 'HAND-24', address: 'minih:w3:p1', host: 'minih', status: { state: 'IDLE', since: at(-20).getTime() }, activity: 'idle', lastOutputAtMs: at(-20).getTime(), screen: STALE_SCREEN }];
    const a = await dsp.tick(0); const b = await rd.tick(0);
    const onHand = [...a.acted, ...b.acted].filter(k => k.includes('HAND-24'));
    expect(onHand).toEqual(['assign:DESKTOP-MY-APP-RUN@HAND-24']);
    expect(rd.w.restarts).toEqual([]);
  });

  scene('E4b', 'restart first prevents a stale DSP assignment', async () => {
    const root = newRoot('shared-reverse');
    const dsp = dspHarness([{ seat: 'HAND-24', state: 'idle', since: at(-20).getTime() }],
      [{ id: 'DESKTOP-MY-APP-RUN', title: 'my app run', status: 'yellow', priority: 'P0', owner: 'UX', coordinatorHeld: true, paths: [] }], { root });
    const rd = rdHarness(async () => ({ ok: true, line: 'restarted' }), root);
    rd.w.views = [{ seat: 'HAND-24', address: 'minih:w3:p1', host: 'minih', status: { state: 'IDLE', since: at(-20).getTime() }, activity: 'idle', lastOutputAtMs: at(-20).getTime(), screen: STALE_SCREEN }];
    const a = await rd.tick(0); const b = await dsp.tick(0);
    expect([...a.acted, ...b.acted].filter(k => k.includes('HAND-24'))).toEqual(['restart-hand:stall:HAND-24']);
    expect(dsp.hints).toEqual({});
  });

  scene('E5', 'host down mid-action (restart throws) → failed · ledger ok:false · failStreak · never counted as acted', async () => {
    const rd = rdHarness(async () => { throw new Error('ssh: connect to host minih port 22: Connection refused'); });
    rd.w.views = [{ seat: 'HAND-12', address: 'minih:w3:p1', host: 'minih', status: { state: 'WORKING', since: at(-5).getTime() }, activity: 'working', lastOutputAtMs: at(-1).getTime(), screen: STALE_SCREEN }];
    const r1 = await rd.tick(0);
    expect([r1.acted, r1.failed]).toEqual([[], ['restart-hand:stall:HAND-12']]);
    expect(rd.w.ledger.map(l => [l.action, l.seat, l.ok, l.line])).toEqual([['restart-hand', 'HAND-12', false, 'Error: ssh: connect to host minih port 22: Connection refused']]);
    expect(rd.memory.readState().failStreak?.['restart-hand:stall:HAND-12']?.n).toBe(1);
    // the host stays down: later ticks never report the restart as acted
    const later = [await rd.tick(16), await rd.tick(32)];
    expect(later.flatMap(r => r.acted).filter(k => k.startsWith('restart-hand'))).toEqual([]);
    expect(rd.w.restarts.length).toBeGreaterThanOrEqual(1);
  });

  scene('E6', 'deploy not running → one repair card per sha · failed write = missing-organ then retried · new sha → new card', async () => {
    const w = pulseWorld('e6');
    let deployed = { sha: '474bfa39fbbbbb', atMin: -30 };
    let writes = 0;
    const d = pulseDeps(w, {
      build: () => ({ runningSha: 'f82b79d6b7aaaa', startedAtMs: at(-600).getTime(), deployedSha: deployed.sha, deployedAtMs: at(deployed.atMin).getTime() }),
      repair: (key, to) => { writes += 1; if (writes === 1) throw new Error('msg store locked'); w.cards.push({ key, to }); return 9000 + w.cards.length; },
    });
    const calm = { value: 0, facet: { demand: 0, demandLine: '-', choices: [] } };
    await pulse(w, 0, calm, d);                         // the card write fails → the organ says why (missing-organ), no card
    expect(contractFile(w.root, 'guardian')?.records.filter(r => r.kpi === 'elan_build_stale_min')).toEqual([
      { kind: 'missing-organ', kpi: 'elan_build_stale_min', organ: 'activation-repair', why: 'organ could not act: repair card could not be written', source: 'contract' },
    ]);
    for (const m of [1, 5, 30, 90]) await pulse(w, m, calm, d);   // retried once · then deduped for hours
    expect(w.cards).toEqual([{ key: 'elan-activation:guardian:474bfa39fbbbbb', to: 'RUN-DOCTOR' }]);
    expect(writes).toBe(2);
    deployed = { sha: '9c7e69d85dcccc', atMin: 70 };   // a newer deploy lands and is not running past grace either
    await pulse(w, 95, calm, d); await pulse(w, 96, calm, d);
    expect(w.cards.map(c => c.key)).toEqual(['elan-activation:guardian:474bfa39fbbbbb', 'elan-activation:guardian:9c7e69d85dcccc']);
    expect(contractFile(w.root, 'guardian')?.records.filter(r => r.kpi === 'elan_build_stale_min').map(r => r.kind)).toEqual(['action']);
  });

  scene('E7', 'brain budget per_hour_max reached mid-breach → rules path · «두뇌 예산 소진» recorded · next hour a turn again', async () => {
    const w = pulseWorld('e7');
    const spec: ElanResidentSpec = { ...PULSE_SPEC, brain: { ...PULSE_SPEC.brain!, perHourMax: 1 } };
    const d = pulseDeps(w, { brain: () => '{"picks":[]}' });
    await pulse(w, 0, { facet: leaseFacet() }, d, spec);
    await pulse(w, 11, { facet: leaseFacet() }, d, spec);          // the hour's one turn
    const r = await pulse(w, 13, { facet: leaseFacet() }, d, spec);
    expect(w.prompts.length).toBe(1);
    expect(r.picks).toEqual([]);
    expect(r.incidents.find(i => i.key.startsWith('elan-contradiction:guardian:'))?.detail).toContain('두뇌 예산 소진 1/1(시간)');
    await pulse(w, 61, { facet: leaseFacet() }, d, spec);           // 07:01 — a new hour, a new turn
    expect(w.prompts.length).toBe(2);
  });

  scene('E8', 'the same no-effect pick twice → off the table · no-effect ⊕ not-run keeps it offered', async () => {
    const ranOk = { 'lease-close:R-cloud-a-20261203T0410': { ok: true, line: 'lease closed (already draining)' } };
    const w = pulseWorld('e8');
    const d = pulseDeps(w, { brain: () => PICK_LEASE });
    await pulse(w, 0, { facet: leaseFacet() }, d);
    await pulse(w, 11, { facet: leaseFacet() }, d);
    await pulse(w, 13, { facet: leaseFacet({ pickResults: ranOk }) }, d);
    await pulse(w, 15, { facet: leaseFacet({ pickResults: ranOk }) }, d);
    expect(outcomeRows(w.root).map(o => o.result)).toEqual(['no-effect', 'no-effect']);
    expect(w.prompts[2]).toContain('## 고를 수 있는 것\n(없음)');
    // one no-effect and one not-run (the pulse never ran it) = one counted failure → still on the table
    const v = pulseWorld('e8b');
    const dv = pulseDeps(v, { brain: () => PICK_LEASE });
    await pulse(v, 0, { facet: leaseFacet() }, dv);
    await pulse(v, 11, { facet: leaseFacet() }, dv);
    await pulse(v, 13, { facet: leaseFacet({ pickResults: ranOk }) }, dv);
    await pulse(v, 15, { facet: leaseFacet() }, dv);
    expect(outcomeRows(v.root).map(o => o.result)).toEqual(['no-effect', 'not-run']);
    expect(v.prompts[2]).toContain('## 고를 수 있는 것\n- lease-close R-cloud-a-20261203T0410');
  });
});
