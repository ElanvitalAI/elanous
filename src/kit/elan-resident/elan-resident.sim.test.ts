// DSP-TO-ELAN sims — the resident Elan organs (kit/elan-resident) on the real DSP body and agent.yaml (supervisorTick = the trigger's
// path). Expected values are independent literals (rule 11): seats · cells · counts · incident keys written out, never rebuilt from
// product constants.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { loadCard } from '../../loop-agent/card.js';
import { fileAgentMemory } from '../../loop-agent/memory.js';
import type { AgentBody, AgentPorts, Observation, VoiceLlm } from '../../loop-agent/runtime.js';
import { tickAgent } from '../../loop-agent/runtime.js';
import { createBody, type Cell, type DspDeps, type Hand, type Hint } from '../../loop-agent/bodies/hand-steward.js';
import { lintAgentDir } from '../../loop-agent/v3/agent-yaml.js';
import { supervisorTick } from '../../loop-agent/v3/supervisor.js';
import { agentVoiceLlm, loopVoicePolicy, resetExhaustedVoiceProviders } from '../../loop-agent/role-llm.js';
import { DEFAULT_LLM } from '../resource-facts/defaults.js';
import { discoverWorkers, mergeDiscovered } from './discovery.js';
import { parseElanResident, parseBrainPicks, withElanOrgans, type ElanOrganDeps, type ElanResidentSpec } from './index.js';

const T0 = new Date('2026-12-03T02:22:00Z');
const at = (min: number): Date => new Date(T0.getTime() + min * 60_000);
let phaseEnv: string | undefined;
beforeAll(() => { phaseEnv = process.env.ELANOUS_PHASE_OFF; process.env.ELANOUS_PHASE_OFF = '1'; });
afterAll(() => { if (phaseEnv === undefined) delete process.env.ELANOUS_PHASE_OFF; else process.env.ELANOUS_PHASE_OFF = phaseEnv; });

/** The 12-03 02:22–02:24Z world: HAND-24 · HAND-18 idle · two P0 cells held by coordinators (UX · TC) · pull hints the hands never
 *  take (their panes' input is blocked — the wake says busy). */
function world(opts: { hands?: Hand[] } = {}) {
  const hands: Hand[] = opts.hands ?? [
    { seat: 'HAND-24', state: 'idle', since: at(-40).getTime() },
    { seat: 'HAND-18', state: 'idle', since: at(-30).getTime() },
    { seat: 'JUD-B', state: 'idle', since: at(-90).getTime(), judge: true },
  ];
  const cells: Cell[] = [
    { id: 'DESKTOP-MY-APP-RUN', title: 'my app run', status: 'yellow', priority: 'P0', owner: 'UX', coordinatorHeld: true, paths: [] },
    { id: 'DESKTOP-SECRET-VAULT', title: 'secret vault', status: 'yellow', priority: 'P0', owner: 'TC', coordinatorHeld: true, paths: [] },
  ];
  const hints: Record<string, Hint> = {}; const mails: Array<{ key: string; to: string }> = [];
  const deps: DspDeps = {
    readHands: () => hands.map(h => ({ ...h })),
    readCells: () => ({ version: '0.4.4', cells: cells.map(c => ({ ...c })) }),
    readHints: () => ({ ...hints }),
    hint: (cell, seat) => { hints[cell] = { seat, until: at(45).toISOString() }; },
    unhint: cell => { if (!hints[cell]) return false; delete hints[cell]; return true; },
    modelFor: () => ({ line: 'model: easy', tier: 'easy' }),
    post: (key, to) => { if (mails.some(m => m.key === key)) return null; mails.push({ key, to }); return 280_350 + mails.length; },
    wake: () => 'wake busy (els-blocked:input=true)',
  };
  return { hands, cells, hints, mails, deps };
}

function harness(w: ReturnType<typeof world>, organs: Partial<ElanOrganDeps> | null) {
  const root = mkdtempSync(join(tmpdir(), 'dsp-elan-'));
  const card = loadCard('dsp');
  const memory = fileAgentMemory(root, card.id, card.supervisor);
  const ports: AgentPorts = { memory, post: () => 1, beat: () => {}, llm: null,
    ...(organs ? { elanOrgans: (existence: string): ElanOrganDeps => ({ agentId: 'dsp', existence, brain: () => null, ...organs }) } : {}) };
  return { card, memory, ports, body: createBody({ stateRoot: root, card }, w.deps) };
}

const fakeLlm = (answer: (user: string) => string, calls: string[]): VoiceLlm => ({
  async complete(_s, user) { calls.push(user); return { text: answer(user), model: 'agy:gemini-4-hydrogen-high' }; },
});

describe('DSP is a resident Elan (one registration)', () => {
  test('agent.yaml lints with elan: · mode resident · one trigger dsp-agent · no task template copy', () => {
    const r = lintAgentDir(resolve(import.meta.dir, '../../../graphs/loop-agents/dsp'), { triggersDir: resolve(import.meta.dir, '../../../graphs/triggers') });
    expect(r.errors).toEqual([]);
    expect(r.compiled?.wake.registeredAs).toBe('dsp-agent');
    // 출처: 내부 문서 `ELAN` §0i (DSP agent.yaml elan: values · toy budget 1/hour) ⊕ §0j (ELAN-INTELLIGENCE-CONTRACT values)
    expect(r.compiled?.elan).toEqual({ selfCheck: { afterMin: 15 }, brain: { model: 'brain-high', perHourMax: 6, timeoutSec: 90, picksMax: 3, periodicEveryMin: 30, outcomesKept: 10, noEffectExcludeAfter: 2 },
      contract: { organs: { idle_hands_with_ready_cells: ['assign', 'claim-for', 'unclaim', 'unassign', 'release-unhealthy-lease', 'requeue-stalled-hand', 'recover-stopped-hand', 'spawn-hand'], blocked_hands: [], working_hands_ratio: ['assign', 'claim-for', 'unclaim', 'release-unhealthy-lease', 'requeue-stalled-hand', 'recover-stalled-hand', 'recover-stopped-hand', 'spawn-hand'] }, silenceBusEveryMin: 60, activationGraceMin: 20, repairTo: 'RUN-DOCTOR' } });
    expect(lintAgentDir(resolve(import.meta.dir, '../../../graphs/loop-agents/_templates/dsp')).present).toBe(false);
  });
  test('elan: lint — self_check required · literals refused · unknown key named', () => {
    const num = (v: unknown) => (v === '$policies.x' ? 5 : null);
    expect(parseElanResident({ brain: { model: 'brain-high', per_hour_max: '$policies.x', timeout_sec: '$policies.x', picks_max: '$policies.x' } }, num).errors)
      .toEqual(['elan.self_check is required (an Elan checks its own verdict)']);
    expect(parseElanResident({ self_check: { after_min: 15 }, extra: 1 }, num).errors)
      .toEqual(['elan.extra: unknown key (self_check | brain | contract)', 'elan.self_check.after_min must be $policies.<name> (≥ 0)']);
    expect(parseElanResident({ self_check: { after_min: '$policies.x' }, brain: { model: '', per_hour_max: '$policies.x', timeout_sec: '$policies.x', picks_max: '$policies.x' } }, num).errors)
      .toEqual(['elan.brain.model names a uses.yaml loop-voice grade, a route id or an ACP ref (agy:… · claude:…)']);
  });
});

describe('02:24Z replay — 2 idle hands ⊕ 2 ready P0 cells', () => {
  test('the first tick hints both (2 assignments) — brain not asked', async () => {
    const w = world(); const calls: string[] = [];
    const h = harness(w, { brain: () => fakeLlm(() => '{"picks":[]}', calls) });
    const { report } = await supervisorTick(h.card, h.body, h.ports, T0);
    expect(report.kpi).toBe(2);
    expect([...report.acted].sort()).toEqual(['assign:DESKTOP-MY-APP-RUN@HAND-24', 'assign:DESKTOP-SECRET-VAULT@HAND-18']);
    expect(calls.length).toBe(0);
  });
  // ELAN-INTELLIGENCE-CONTRACT (coordinator 12-03 ③): the KPI is the demand — 2 hinted-but-idle hands next to 2 ready cells read 2,
  // not the rule-filtered «0 met» the 12-03 receipts show
  test('hints never taken: KPI 2 (demand) 2 min later · 20 min later the brain\'s pick', async () => {
    const w = world(); const calls: string[] = [];
    const h = harness(w, { brain: () => fakeLlm(() => '{"picks":[{"action":"unassign","target":"DESKTOP-MY-APP-RUN@HAND-24","why":"wake blocked"},{"action":"assign","target":"NOT-A-CELL@HAND-24","why":"outside"}]}', calls) });
    await supervisorTick(h.card, h.body, h.ports, T0);
    const r2 = (await supervisorTick(h.card, h.body, h.ports, at(2))).report;
    expect(r2.kpi).toBe(2); expect(r2.kpiOk).toBe(false);  // the demand itself — no rule-filtered green
    const r3 = (await supervisorTick(h.card, h.body, h.ports, at(20))).report;
    expect(r3.kpi).toBe(2); expect(r3.kpiOk).toBe(false);  // no silent green
    expect(calls.length).toBe(1);
    expect(r3.acted).toEqual(['unassign:DESKTOP-MY-APP-RUN@HAND-24']); // the pick outside the table was dropped
    expect(w.hints['DESKTOP-MY-APP-RUN']).toBeUndefined();
    const tick = h.memory.cases(50).filter(c => c.kind === 'tick').pop();
    expect(tick?.why).toContain('idle_hands_with_ready_cells 2');
  });
});

describe('self-check on a toy body (contradiction · budget · fail-safe)', () => {
  // 출처: 내부 문서 `ELAN` §0i (DSP agent.yaml elan: values · toy budget 1/hour)
  const spec: ElanResidentSpec = { selfCheck: { afterMin: 10 }, brain: { model: 'agy:gemini-4-hydrogen-high', perHourMax: 1, timeoutSec: 30, picksMax: 2 } };
  const toy = (kpi: number, demand: number, plan: string[]): AgentBody => ({
    observe: (): Observation & { elan: unknown } => ({ kpi, subjects: [], facts: ['toy'], elan: { demand, demandLine: `demand ${demand}`, choices: [{ action: 'fix', target: 'A', why: 'a' }, { action: 'fix', target: 'B', why: 'b' }] } }),
    plan: () => plan.map(t => ({ action: 'fix', target: t, why: 'rule' })),
    actions: { fix: { describe: 'fix', run: () => ({ ok: true, line: 'ok' }) } },
  });
  const ctx = (min: number, state: { acted: Record<string, string>; marks?: Record<string, string> }) =>
    ({ now: at(min), card: loadCard('dsp'), state, recall: null, level: 'live' }) as unknown as Parameters<AgentBody['observe']>[0];

  test('KPI met but demand > 0 for after_min → breach (KPI = demand) ⊕ one incident to the L0 with the cause', async () => {
    const state = { acted: {} as Record<string, string> };
    const body = withElanOrgans(toy(0, 2, []), { ...spec, brain: null }, { agentId: 'dsp', existence: 'x', brain: () => null });
    const o1 = await body.observe(ctx(0, state));
    expect(o1.kpi).toBe(0); expect(o1.incidents).toBeUndefined();
    const o2 = await body.observe(ctx(11, state));
    expect(o2.kpi).toBe(2);
    expect(o2.incidents?.map(i => [i.key, i.owner])).toEqual([['elan-contradiction:dsp:kpi-met-but-demand+acted-0', 'OP']]);
    expect(o2.facts.some(f => f.startsWith('엘란 자기 점검 위반 — kpi-met-but-demand'))).toBe(true);
  });
  test('breach and acted 0 (cooldown) → acted-0 · an action that ran OK restarts the clock', async () => {
    const state = { acted: { 'fix:A': at(-60).toISOString() } as Record<string, string> };
    const body = withElanOrgans(toy(1, 1, ['A']), { ...spec, brain: null }, { agentId: 'dsp', existence: 'x', brain: () => null });
    await body.observe(ctx(0, state));
    expect((await body.observe(ctx(12, state))).incidents?.map(i => i.key)).toEqual(['elan-contradiction:dsp:acted-0']);
    state.acted['fix:B'] = at(13).toISOString();
    expect((await body.observe(ctx(14, state))).incidents).toBeUndefined();
    expect((await body.observe(ctx(20, state))).incidents).toBeUndefined();   // 6 min after the act < after_min 10
    expect((await body.observe(ctx(25, state))).incidents?.map(i => i.key)).toEqual(['elan-contradiction:dsp:acted-0']);
  });
  test('ticks further apart than the window: the previous tick\'s act counts, an older one does not', async () => {
    const state: { acted: Record<string, string>; lastTickAt?: string } = { acted: {} };
    const body = withElanOrgans(toy(1, 1, ['A']), { ...spec, brain: null }, { agentId: 'dsp', existence: 'x', brain: () => null });
    await body.observe(ctx(0, state));
    state.acted['fix:B'] = state.lastTickAt = at(5).toISOString();
    expect((await body.observe(ctx(25, state))).incidents).toBeUndefined();
    state.lastTickAt = at(25).toISOString(); // the tick at 25 did nothing
    expect((await body.observe(ctx(45, state))).incidents?.map(i => i.key)).toEqual(['elan-contradiction:dsp:acted-0']);
  });
  test('brain budget: 1 turn per hour — the second breach in the hour asks nothing', async () => {
    const calls: string[] = []; const state = { acted: {} as Record<string, string> };
    const body = withElanOrgans(toy(0, 2, []), spec, { agentId: 'dsp', existence: 'x', brain: () => fakeLlm(() => '{"picks":[{"action":"fix","target":"B","why":"b"}]}', calls) });
    await body.observe(ctx(0, state));
    const o = await body.observe(ctx(11, state));
    expect(body.plan(o, ctx(11, state)).map(p => p.target)).toEqual(['B']);
    const o2 = await body.observe(ctx(15, state));
    expect(calls.length).toBe(1);
    expect(body.plan(o2, ctx(15, state))).toEqual([]);
    expect(o2.facts.some(f => f.includes('두뇌 예산 소진 1/1(시간)'))).toBe(true);
  });
  test('brain unavailable or throwing → the rules\' plan runs unchanged · the incident says «두뇌 막힘»', async () => {
    for (const brain of [() => null, () => ({ complete: async () => { throw new Error('quota exhausted'); } })] as Array<ElanOrganDeps['brain']>) {
      const state = { acted: {} as Record<string, string> };
      const body = withElanOrgans(toy(2, 2, ['A', 'B']), spec, { agentId: 'dsp', existence: 'x', brain });
      await body.observe(ctx(0, state));
      const o = await body.observe(ctx(11, state));
      expect(body.plan(o, ctx(11, state)).map(p => p.target)).toEqual(['A', 'B']);
      expect(o.incidents?.[0]?.detail).toContain('두뇌 막힘');
    }
  });
  test('apex route exhaustion and hourly limit retain the rule ladder and escalate to OP', async () => {
    resetExhaustedVoiceProviders();
    try {
      const calls: string[] = [];
      const routed = agentVoiceLlm(
        { id: 'dsp', voice: { role: 'coordinator', model: 'apex' } },
        { site: 'test:brain', declaredModelOnly: true, purpose: 'brain' },
        { resolve: () => null, fallbacks: () => [], provider: (name, model) => ({ name, model }),
          stream: async (_prompt, options) => { calls.push(String(options.model)); throw new Error('provider unavailable'); } },
        loopVoicePolicy(), DEFAULT_LLM.routes,
        { sample: () => ({ levels: { default: 'L0', team: 'L0', third: 'L0' }, at: T0.toISOString() }), now: () => T0.getTime() },
      );
      expect(routed.grade).toBe('apex-judge');
      // BRAIN-APEX-DROP-SOL (대표 12-19): the shipped grade row, every step tried once
      expect(routed.chain.map(c => c.id)).toEqual((loopVoicePolicy().grades['apex-judge'] ?? []).map(s => s.replace(/^route:/, '').split('@')[0]!));
      const state = { acted: {} as Record<string, string> };
      const body = withElanOrgans(toy(2, 2, ['A', 'B']), { ...spec, brain: { ...spec.brain!, model: 'apex' } },
        { agentId: 'dsp', existence: 'x', brain: () => routed.llm });
      await body.observe(ctx(0, state));
      const failed = await body.observe(ctx(11, state));
      expect(calls).toHaveLength(routed.chain.length);
      expect(body.plan(failed, ctx(11, state)).map(p => p.target)).toEqual(['A', 'B']);
      expect(failed.incidents?.[0]?.owner).toBe('OP');
      expect(failed.incidents?.[0]?.detail).toContain('두뇌 막힘');
      const limited = await body.observe(ctx(15, state));
      expect(calls).toHaveLength(routed.chain.length);
      expect(body.plan(limited, ctx(15, state)).map(p => p.target)).toEqual(['A', 'B']);
      expect(limited.incidents?.[0]?.owner).toBe('OP');
      expect(limited.incidents?.[0]?.detail).toContain('두뇌 예산 소진 1/1(시간)');
    } finally { resetExhaustedVoiceProviders(); }
  });
  test('parseBrainPicks keeps only table pairs · caps · unparseable = null', () => {
    const table = [{ action: 'assign', target: 'X@H1', why: 'w' }, { action: 'assign', target: 'Y@H2', why: 'w' }];
    expect(parseBrainPicks('ok {"picks":[{"action":"assign","target":"Y@H2"},{"action":"assign","target":"Z@H9"},{"action":"assign","target":"X@H1"}]}', table, 1)).toEqual([{ action: 'assign', target: 'Y@H2', why: 'w' }]);
    expect(parseBrainPicks('no json', table, 3)).toBeNull();
  });
});

describe('brain unavailable on the real DSP path → the deterministic pairing still assigns', () => {
  test('a stuck clock 30 min old ⊕ brain throws → both P0 cells hinted this tick', async () => {
    const w = world();
    const h = harness(w, { brain: () => ({ complete: async () => { throw new Error('ACP quota exhausted'); } }) });
    const st = h.memory.readState(); h.memory.writeState({ ...st, marks: { 'elan:since': at(-30).toISOString() } });
    const { report } = await supervisorTick(h.card, h.body, h.ports, T0);
    expect([...report.acted].sort()).toEqual(['assign:DESKTOP-MY-APP-RUN@HAND-24', 'assign:DESKTOP-SECRET-VAULT@HAND-18']);
  });
});

describe('discovery — VM-bound hands count', () => {
  const registry = [
    { address: 'HAND-CC-24', host: 'cloud-a', target: 'els:w3:p2', wake: 'els', runtime: 'claude-code' },
    { address: 'HAND-AGY-6', host: 'cloud-a', target: 'els:w3:p5', wake: 'els' },
    { address: 'HAND-CC-27', host: 'cloud-b', target: 'els:w1:p1', wake: 'els' },
    { address: 'OP', host: 'local', target: 'els:w0:p1', wake: 'els' },
  ];
  const panes = [
    { address: 'cloud-a:w3:p2', host: 'cloud-a', status: { state: 'IDLE', since: at(-12).getTime() } },
    { address: 'cloud-a:w3:p5', host: 'cloud-a', status: { state: 'WORKING', since: at(-3).getTime() } },
  ];
  test('registry target ⊕ pane rows → idle / working · a host with no listed pane → unobserved · non-workers skipped', () => {
    const d = discoverWorkers({ registry, panes, live: new Set(), isWorker: s => s.startsWith('HAND-') });
    expect(d.found.map(x => [x.seat, x.state])).toEqual([['HAND-CC-24', 'idle'], ['HAND-AGY-6', 'working']]);
    expect(d.unobserved).toEqual([{ seat: 'HAND-CC-27', host: 'cloud-b' }]);
    expect(discoverWorkers({ registry, panes: null, live: new Set(), isWorker: s => s.startsWith('HAND-') }).unobserved.length).toBe(3);
  });
  test('the pool said «no pane» → merged idle → DSP KPI counts it (1 hand ⊕ 1 ready cell = 1)', async () => {
    const pool: Hand[] = [{ seat: 'HAND-CC-24', state: 'no-pane' }, { seat: 'HAND-CC-27', state: 'no-pane' }];
    const d = discoverWorkers({ registry, panes, live: new Set(), isWorker: s => s.startsWith('HAND-') });
    const merged = mergeDiscovered(pool, d, (x, prev) => ({ ...prev, seat: x.seat, state: x.state, ...(x.since !== undefined ? { since: x.since } : {}) }) as Hand);
    expect(merged.map(x => [x.seat, x.state])).toEqual([['HAND-CC-24', 'idle'], ['HAND-CC-27', 'no-pane'], ['HAND-AGY-6', 'working']]);
    const w = world({ hands: merged });
    w.cells.splice(1, 1);
    const h = harness(w, null);
    const r = await tickAgent(h.card, h.body, h.ports, T0);
    expect(r.kpi).toBe(1);
    expect(r.acted).toEqual(['assign:DESKTOP-MY-APP-RUN@HAND-CC-24']);
  });
});
