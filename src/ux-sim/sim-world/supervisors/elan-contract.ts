// SIM-WORLD supervisors · EIC-* — ELAN-INTELLIGENCE-CONTRACT (대표 12-03 16:3x «엘란이 기획만큼 똑똑하지 않다» · «시뮬레이션도 충분히»).
// The shared resident organs (src/kit/elan-resident: withElanOrgans · runPulseElan · elanDecide) on the REAL DSP body + agent.yaml
// (supervisorTick = the trigger's path) and on a pulse body shaped like the guardian's (runPulseElan = the guardian cli's path),
// each in its own test universe (ctx.universeRoot · contract file · missing-organ list · pick outcomes · decision receipts).
// Jev is a scripted transport (the real kit/jev-decide call path · the real jev-sites.yaml rows); the brain is a scripted LLM.
// Every expectation is an independent literal (rule 11) — organ names, records, counts, reasons written out.
//
// Today's cases (12-03 evidence) end to end:
//   EIC-GUARDIAN-REVIEW-SLOTS   review_slot_wait_p50 18 vs ≤ 2 → organ review-cap-raise acts (action record) · no headroom →
//                               missing-organ with the reason · organ quiet with no reason → silence defect ⊕ ONE bus line per hour
//   EIC-DSP-LEASE-HOLDER        WIP-1 behind an erroring lease holder → Jev (elan.dsp.lease-holder) release-and-retarget → the
//                               lease moves to an idle healthy hand the same tick
//   EIC-TRAIN-SAME-CELL         two PRs on one cell: «close» is destructive → fenced (never offered to Jev) · Jev keeps both ·
//                               Jev away → the rule's close is fenced → ask-owner
//   EIC-AUTOPILOT-AUTH-LOOP     a 2 h auth loop: the table is wider than keep/off — Jev picks reauth · the contract names the
//                               missing organ reauth-account (declared, not built)
//   EIC-GUARDIAN-BLIND-KPIS     three `?` KPIs → each a typed unobservable(reason) (0 defects) · a bare null = blind defect
//   EIC-STALE-RECEIPTS          a receipt from a host that went down 3 h ago → unobservable(stale …), never today's value
//   EIC-REMOTE-APPROVAL-UNSEEN  approvals on a host whose panes were not listed → unobservable(reason) · discovery «unobserved»
// Coordinator 12-03 evidence (elan-brain.jsonl):
//   EIC-SAME-PICK-NO-EFFECT     5 turns picked the same lease-close → outcomes recorded · no effect ×2 → off the table ⊕ missing-organ
//   EIC-BRAIN-MISSING-ORGAN     no choice fits → the brain answers missing:[review-cap-raise] → recorded and counted
//   EIC-DSP-DEMAND-KPI          2 idle hands with untaken hints next to 2 ready cells → KPI 2 (demand), not «0 met»
//   EIC-PERIODIC-JUDGMENT       no breach → one budgeted turn per periodic_every_min (the first tick starts the clock)
// Negative:
//   EIC-JEV-TIMEOUT-FALLBACK    Jev hangs → rule fallback recorded with «jev unavailable: timeout»
//   EIC-DESTRUCTIVE-NEVER-AUTO  `rm -rf` approval: Jev 0.99 approve → still never auto-approved (fence) · rule approve → ask-human
//   EIC-STALE-SHA-REPAIR        deploy not running past grace → ONE repair card ⊕ action record · inside grace → none · no port →
//                               missing-organ
// ELAN-GAP-GUARDIAN-959CE6CD01EEE5C5 (12-09 · brain named credential-renew 17× in 24h):
//   EIC-GUARDIAN-CREDENTIAL-RENEW  subs_kpi_breached (codex-home team·third 자격 만료·정지) with no organ → the brain names
//                               credential-renew as missing · the table declares it → the ladder acts (action record · 0 missing ·
//                               0 defects) and the brain stops naming credential-renew
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import type { AgentPorts, VoiceLlm } from '../../../loop-agent/runtime.js';
import { createBody, type Cell, type DspDeps, type Hand, type Hint } from '../../../loop-agent/bodies/hand-steward.js';
import { supervisorTick } from '../../../loop-agent/v3/supervisor.js';
import { readJevSites, BUILTIN_JEV_SITES_FILE, type JevSitesTable } from '../../../kit/jev-decide/index.js';
import type { JevRequest, JevResponse } from '../../../decide/jev.js';
import {
  aggregateMissingOrgans, appendJsonl, elanContractPath, freshReading, missingOrgansPath, pickOutcomesPath, readMissingOrgans, unobservable,
  valueReading, writeContractFile, type BuildFacts, type ElanContractFile, type ElanOrganDeps, type ElanResidentSpec,
} from '../../../kit/elan-resident/index.js';
import { runPulseElan } from '../../../kit/elan-resident/pulse.js';
import { elanDecide, type ElanDecision } from '../../../kit/elan-resident/decide.js';
import { discoverWorkers } from '../../../kit/elan-resident/discovery.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const T0 = new Date('2026-12-03T06:00:00.000Z');
// 출처: sim clock unit — one minute in ms (a time unit, not a tuning bound)
const MIN = 60_000;
const at = (m: number): Date => new Date(T0.getTime() + m * MIN);
const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
const check = (reason: string, got: unknown, want: unknown): SimWorldScenarioOutcome | null => (same(got, want) ? null : fail(reason, `got ${JSON.stringify(got)} want ${JSON.stringify(want)}`));

// ── the pulse world (the guardian cli path: runPulseElan over one pulse's result) ─────────────────────────────────────────

/** A literal resident spec (independent of any agent.yaml — rule 11). */
const PULSE_SPEC: ElanResidentSpec = {
  selfCheck: { afterMin: 10 },
  brain: { model: 'apex', perHourMax: 6, timeoutSec: 30, picksMax: 2, periodicEveryMin: 30, outcomesKept: 10, noEffectExcludeAfter: 2 },
  contract: { organs: { review_slot_wait_p50: ['review-cap-raise'], vm_drain_stale: ['lease-close'] }, silenceBusEveryMin: 60, activationGraceMin: 20, repairTo: 'RUN-DOCTOR' },
};
const PULSE_ACTIONS = ['review-cap-raise', 'lease-close', 'assign-proposal'];

interface PulseWorld { root: string; bus: Array<{ key: string; line: string }>; cards: Array<{ key: string; to: string }>; prompts: string[]; receipts: Array<Record<string, unknown>> }
function pulseDeps(w: PulseWorld, opts: { brain?: (user: string) => string; build?: BuildFacts | null; repair?: boolean } = {}): ElanOrganDeps {
  return {
    agentId: 'guardian', existence: '수호자 — 자원이 일을 막지 않는다',
    brain: () => (opts.brain ? { async complete(_s, user) { w.prompts.push(user); return { text: opts.brain!(user), model: 'apex' }; } } satisfies VoiceLlm : null),
    receipt: (row) => { w.receipts.push(row); },
    contract: {
      write: (f) => writeContractFile(w.root, f),
      missing: (row) => appendJsonl(missingOrgansPath(w.root), row),
      outcome: (row) => appendJsonl(pickOutcomesPath(w.root, 'guardian'), row),
      bus: (key, line) => { w.bus.push({ key, line }); },
    },
    ...(opts.build !== undefined ? { build: () => opts.build ?? null } : {}),
    ...(opts.repair ? { repair: (key: string, to: string) => { if (w.cards.some(c => c.key === key)) return null; w.cards.push({ key, to }); return 9000 + w.cards.length; } } : {}),
  };
}
const contractFile = (root: string, agent: string): ElanContractFile | null => {
  const p = elanContractPath(root, agent);
  return existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) as ElanContractFile : null;
};
async function pulse(w: PulseWorld, min: number, input: { value?: number | null; facet: Parameters<typeof runPulseElan>[2]['facet']; acted?: Record<string, string>; actions?: string[] }, deps: ElanOrganDeps, spec: ElanResidentSpec = PULSE_SPEC) {
  return runPulseElan(spec, deps, {
    agentId: 'guardian', address: 'GUARDIAN', supervisor: 'OP', now: at(min),
    kpi: { name: 'subs_kpi_breached', target: 0, dir: 'at_most', unit: '서브' },
    value: input.value === undefined ? 1 : input.value, facts: ['pulse'], facet: input.facet, acted: input.acted ?? {}, actions: input.actions ?? PULSE_ACTIONS,
  }, w.root);
}
const newPulseWorld = (ctx: SimWorldScenarioContext, name: string): PulseWorld => ({ root: join(ctx.universeRoot, name), bus: [], cards: [], prompts: [], receipts: [] });
const reviewKpi = (v: number) => ({ name: 'review_slot_wait_p50', dir: 'at_most' as const, target: 2, reading: valueReading(v) });
const kinds = (f: ElanContractFile | null): string[] => (f?.records ?? []).map(r => `${r.kind}:${r.kpi}${'organ' in r ? `:${r.organ}` : ''}`);

// ── the DSP world (the real body ⊕ agent.yaml through supervisorTick) ──────────────────────────────────────────────────

function dspWorld(opts: { hands: Hand[]; hints?: Record<string, Hint>; cells?: Cell[]; decide?: DspDeps['decide']; health?: DspDeps['readHandHealth'] }) {
  const cells: Cell[] = opts.cells ?? [
    { id: 'DESKTOP-MY-APP-RUN', title: 'my app run', status: 'yellow', priority: 'P0', owner: 'UX', coordinatorHeld: true, paths: [] },
    { id: 'DESKTOP-SECRET-VAULT', title: 'secret vault', status: 'yellow', priority: 'P0', owner: 'TC', coordinatorHeld: true, paths: [] },
  ];
  const hints: Record<string, Hint> = { ...(opts.hints ?? {}) }; const mails: Array<{ key: string; to: string }> = []; const unclaimed: string[] = [];
  const deps: DspDeps = {
    readHands: () => opts.hands.map(h => ({ ...h })),
    readCells: () => ({ version: '0.4.4', cells: cells.map(c => ({ ...c })) }),
    readHints: () => ({ ...hints }),
    hint: (cell, seat) => { hints[cell] = { seat, until: at(45).toISOString() }; },
    unhint: cell => { if (!hints[cell]) return false; delete hints[cell]; return true; },
    modelFor: () => ({ line: 'model: easy', tier: 'easy' }),
    post: (key, to) => { if (mails.some(m => m.key === key)) return null; mails.push({ key, to }); return 281_000 + mails.length; },
    wake: () => 'woke',
    unclaim: (cell, seat) => { unclaimed.push(`${cell}@${seat}`); return true; },
    ...(opts.decide ? { decide: opts.decide } : {}),
    ...(opts.health ? { readHandHealth: opts.health } : {}),
  };
  return { hints, mails, unclaimed, deps };
}
function dspHarness(ctx: SimWorldScenarioContext, name: string, w: ReturnType<typeof dspWorld>, organs: Partial<ElanOrganDeps>) {
  const root = join(ctx.universeRoot, name);
  const card = loadCard('dsp');
  const memory = fileAgentMemory(root, card.id, card.supervisor);
  const ports: AgentPorts = { memory, post: () => 1, beat: () => {}, llm: null,
    elanOrgans: (existence: string): ElanOrganDeps => ({ agentId: 'dsp', existence, brain: () => null,
      contract: { write: (f) => writeContractFile(root, f), missing: (row) => appendJsonl(missingOrgansPath(root), row) }, ...organs }) };
  return { root, card, memory, ports, body: createBody({ stateRoot: root, card }, w.deps) };
}

/** Jev over the real kit call path with a scripted answer (state ⊕ the criteria it was offered are kept). */
function jevScript(answer: (req: JevRequest) => Record<string, number> | 'hang' | 'http-500', seen: JevRequest[]) {
  return {
    transport: async (req: JevRequest, signal: AbortSignal): Promise<JevResponse> => {
      seen.push(req);
      const a = answer(req);
      if (a === 'hang') return new Promise<JevResponse>((_, reject) => signal.addEventListener('abort', () => reject(new Error('aborted'))));
      if (a === 'http-500') throw new Error('Jev HTTP 500');
      return { model: 'jev-sim', answers: { pick: { type: 'choice', probabilities: a } } };
    },
    log: () => {},
  };
}
const SITES = (): JevSitesTable => readJevSites([BUILTIN_JEV_SITES_FILE]);
const criteriaOf = (r: JevRequest | undefined): string[] => Object.keys((r?.questions.pick as { criteria?: Record<string, unknown> } | undefined)?.criteria ?? {}).sort();

// ── scenarios ─────────────────────────────────────────────────────────────────────────────────────────────────────

export const elanContractScenarios: readonly SimWorldScenario[] = [
  {
    id: 'EIC-GUARDIAN-REVIEW-SLOTS',
    title: 'review_slot_wait_p50 18 vs ≤ 2 → organ acts · no headroom → missing-organ(reason) · quiet organ → silence defect ⊕ one bus line/hour',
    async run(ctx) {
      // ① the organ ran this pulse (stamped at the pulse time) → action record · defects 0
      const a = newPulseWorld(ctx, 'acts');
      await pulse(a, 0, { facet: { demand: 1, demandLine: 'review 18', choices: [], kpis: [reviewKpi(18)], organChoices: [{ action: 'review-cap-raise', target: 'host-a', why: 'host-a review 2→3 (cap 4)' }] },
        acted: { 'review-cap-raise:host-a': at(0).toISOString() } }, pulseDeps(a, { build: null }));
      const fa = contractFile(a.root, 'guardian');
      const r1 = check('acted-record', [kinds(fa).filter(k => k.startsWith('action')), fa?.kpi.defects], [['action:review_slot_wait_p50:review-cap-raise'], 0]);
      if (r1) return r1;
      // ② no headroom → the organ declines with a reason → missing-organ row in the list OP reads
      const b = newPulseWorld(ctx, 'declined');
      await pulse(b, 0, { facet: { demand: 1, demandLine: 'review 18', choices: [], kpis: [reviewKpi(18)], declined: { 'review-cap-raise': 'every host at its POOL-CAPS review cap (host-a 4/4 · host-b 2/2)' } } }, pulseDeps(b, { build: null }));
      const list = aggregateMissingOrgans(readMissingOrgans(b.root));
      const r2 = check('declined-missing', list.filter(x => x.organ === 'review-cap-raise').map(x => [x.agent, x.kpis, x.why]),
        [['guardian', ['review_slot_wait_p50'], 'organ could not act: every host at its POOL-CAPS review cap (host-a 4/4 · host-b 2/2)']]);
      if (r2) return r2;
      if (contractFile(b.root, 'guardian')?.kpi.defects !== 0) return fail('declined-defects', JSON.stringify(contractFile(b.root, 'guardian')?.kpi));
      // ③ the organ exists, did nothing and said nothing → silence (defect 1) · bus once per hour · the KPI file moves 0 → 1
      const c = newPulseWorld(ctx, 'silent');
      const d = pulseDeps(c, { build: null });
      await pulse(c, 0, { facet: { demand: 1, demandLine: 'review 18', choices: [], kpis: [reviewKpi(18)] } }, d);
      await pulse(c, 20, { facet: { demand: 1, demandLine: 'review 18', choices: [], kpis: [reviewKpi(18)] } }, d);
      const fc = contractFile(c.root, 'guardian');
      const r3 = check('silence', [fc?.kpi.defects, fc?.kpi.silence, c.bus.map(x => x.key)], [1, 1, ['elan-contract-defect:guardian:2026-12-03T06']]);
      if (r3) return r3;
      await pulse(c, 61, { facet: { demand: 1, demandLine: 'review 18', choices: [], kpis: [reviewKpi(18)] } }, d);
      return check('silence-hourly', c.bus.map(x => x.key), ['elan-contract-defect:guardian:2026-12-03T06', 'elan-contract-defect:guardian:2026-12-03T07']) ?? { ok: true };
    },
  },
  {
    id: 'EIC-SAME-PICK-NO-EFFECT',
    title: 'the same lease-close picked with no effect twice → off the table ⊕ missing-organ(outcome) · outcomes reach the next prompt',
    async run(ctx) {
      const w = newPulseWorld(ctx, 'w');
      const d = pulseDeps(w, { build: null, brain: () => '{"picks":[{"action":"lease-close","target":"R-cloud-a-20261203T0410","why":"draining 112m"}]}' });
      const facet = { demand: 2, demandLine: 'draining 1 · review 18', choices: [{ action: 'lease-close', target: 'R-cloud-a-20261203T0410', why: 'cloud-a draining 112분' }], kpis: [reviewKpi(18)],
        declined: { 'review-cap-raise': 'not built in this pulse world' } };
      // breach opens at 0 · brain turns at 11, 13, 15 · each pick «ran OK» (pickResults) but the demand stays 2
      await pulse(w, 0, { facet }, d);
      await pulse(w, 11, { facet }, d);
      await pulse(w, 13, { facet: { ...facet, pickResults: { 'lease-close:R-cloud-a-20261203T0410': { ok: true, line: 'lease closed (already draining)' } } } }, d);
      await pulse(w, 15, { facet: { ...facet, pickResults: { 'lease-close:R-cloud-a-20261203T0410': { ok: true, line: 'lease closed (already draining)' } } } }, d);
      const outcomes = readFileSync(pickOutcomesPath(w.root, 'guardian'), 'utf8').trim().split('\n').map(l => (JSON.parse(l) as { result: string }).result);
      const r1 = check('outcomes', outcomes, ['no-effect', 'no-effect']);
      if (r1) return r1;
      // the 2nd turn's prompt carried the first outcome · the 3rd turn's table no longer offers lease-close (the declared organs
      // without a target are listed instead, so the brain can name what is missing)
      if (!w.prompts[1]?.includes('lease-close:R-cloud-a-20261203T0410 → no-effect')) return fail('prompt-outcome', w.prompts[1] ?? '(none)');
      const r2 = check('turns', [w.prompts.length, w.prompts[2]?.includes('## 고를 수 있는 것\n(없음)'), w.prompts[2]?.includes('## 지금 대상이 없는 기관\n- review-cap-raise\n- lease-close')], [3, true, true]);
      if (r2) return r2;
      const list = aggregateMissingOrgans(readMissingOrgans(w.root)).filter(x => x.organ === 'lease-close').map(x => [x.sources, x.why]);
      return check('excluded-missing', list, [[['outcome'], 'pick lease-close:R-cloud-a-20261203T0410 had no effect ×2 — off the brain\'s table (an organ that moves this KPI is missing)']]) ?? { ok: true };
    },
  },
  {
    id: 'EIC-BRAIN-MISSING-ORGAN',
    title: 'no choice fits the breach → the brain names the missing organ → recorded (source brain) and counted',
    async run(ctx) {
      const w = newPulseWorld(ctx, 'w');
      const d = pulseDeps(w, { build: null, brain: () => '{"picks":[],"missing":[{"organ":"review-cap-raise","why":"리뷰 대기 18 — 슬롯을 옮길 기관이 표에 없다"}]}' });
      const facet = { demand: 1, demandLine: 'review 18', choices: [], kpis: [reviewKpi(18)], declined: { 'review-cap-raise': 'no candidate host listed this pulse' } };
      await pulse(w, 0, { facet }, d);
      const r = await pulse(w, 11, { facet }, d);
      if (w.prompts.length !== 1 || !w.prompts[0]!.includes('## 지금 대상이 없는 기관\n- review-cap-raise')) return fail('prompt-organs', w.prompts[0] ?? '(none)');
      const rows = readMissingOrgans(w.root).filter(x => x.source === 'brain').map(x => [x.organ, x.why]);
      const r1 = check('brain-missing', rows, [['review-cap-raise', '리뷰 대기 18 — 슬롯을 옮길 기관이 표에 없다']]);
      if (r1) return r1;
      if (!r.facts.some(f => f.includes('없는 기관 review-cap-raise'))) return fail('fact', r.facts.join(' | '));
      return check('counted', contractFile(w.root, 'guardian')?.kpi.missing_organs, 2) ?? { ok: true };
    },
  },
  {
    id: 'EIC-PERIODIC-JUDGMENT',
    title: 'no breach → one budgeted turn per periodic_every_min (the first tick starts the clock, no turn)',
    async run(ctx) {
      const w = newPulseWorld(ctx, 'w');
      const d = pulseDeps(w, { build: null, brain: () => '{"picks":[]}' });
      const facet = { demand: 0, demandLine: 'calm', choices: [{ action: 'assign-proposal', target: 'supply:land', why: 'trend' }], kpis: [reviewKpi(1)] };
      for (const m of [0, 10, 29, 31, 45, 62]) await pulse(w, m, { value: 0, facet }, d);
      return check('periodic-turns', w.receipts.map(r => [r.at, r.periodic]), [['2026-12-03T06:31:00.000Z', true], ['2026-12-03T07:02:00.000Z', true]]) ?? { ok: true };
    },
  },
  {
    id: 'EIC-GUARDIAN-BLIND-KPIS',
    title: 'three `?` KPIs → typed unobservable(reason) (0 defects) · a bare null → blind defect ⊕ bus',
    async run(ctx) {
      const typed = newPulseWorld(ctx, 'typed');
      const kpis = [
        { name: 'review_slot_wait_p50', dir: 'at_most' as const, target: 2, reading: unobservable('stage-slots.json: stages.review.kpi.waitP50 absent') },
        { name: 'burst_hosts_ready', dir: 'at_least' as const, target: 1, reading: unobservable('vm cloud list timed out (aws · 20s)') },
        { name: 'out_of_policy_model_tabs', dir: 'at_most' as const, target: 0, reading: unobservable('els panes not listed (els server down)') },
      ];
      await pulse(typed, 0, { value: 0, facet: { demand: 0, demandLine: '-', choices: [], kpis } }, pulseDeps(typed, { build: null }));
      const f1 = contractFile(typed.root, 'guardian');
      const r1 = check('typed', [kinds(f1).filter(k => k.startsWith('unobservable')).length, f1?.kpi.defects, typed.bus.length], [4, 0, 0]);
      if (r1) return r1;   // 3 KPIs ⊕ elan_build_stale_min (no build port → typed too)
      const blind = newPulseWorld(ctx, 'blind');
      await pulse(blind, 0, { value: 0, facet: { demand: 0, demandLine: '-', choices: [], kpis: [{ ...kpis[0]!, reading: null }] } }, pulseDeps(blind, { build: null }));
      const f2 = contractFile(blind.root, 'guardian');
      return check('blind', [f2?.kpi.blind, f2?.kpi.defects, blind.bus.map(b => b.line.includes('review_slot_wait_p50 값도 이유도 없음(?)'))], [1, 1, [true]]) ?? { ok: true };
    },
  },
  {
    id: 'EIC-STALE-RECEIPTS',
    title: 'a land receipt from a host down 3 h → unobservable(stale …) · a fresh one → its value',
    async run() {
      const now = at(0).getTime();
      const stale = freshReading(4, at(-180).getTime(), now, 30, 'land receipt cloud-a');
      const fresh = freshReading(4, at(-5).getTime(), now, 30, 'land receipt host-a');
      return check('stale', [stale, fresh], [{ kind: 'unobservable', reason: 'stale: land receipt cloud-a 180m old > 30m' }, { kind: 'value', value: 4 }]) ?? { ok: true };
    },
  },
  {
    id: 'EIC-REMOTE-APPROVAL-UNSEEN',
    title: 'approval prompts on a host whose panes were not listed → unobserved hands ⊕ KPI unobservable(reason), never 0',
    async run(ctx) {
      const d = discoverWorkers({ registry: [{ address: 'HAND-AGY-5', host: 'cloud-b', target: 'els:w1:p2', wake: 'els' }], panes: [{ address: 'host-a:w2:p1', host: 'host-a', status: { state: 'IDLE' } }], live: new Set(), isWorker: () => true });
      const reason = d.unobserved.length ? `remote panes not listed: ${d.unobserved.map(u => `${u.seat}@${u.host}`).join(' · ')}` : '';
      const w = newPulseWorld(ctx, 'w');
      await pulse(w, 0, { value: 0, facet: { demand: 0, demandLine: '-', choices: [], kpis: [{ name: 'hand_approvals_waiting', dir: 'at_most', target: 0, reading: reason ? unobservable(reason) : valueReading(0) }] } }, pulseDeps(w, { build: null }));
      const f = contractFile(w.root, 'guardian');
      return check('unseen', [f?.records.find(r => r.kpi === 'hand_approvals_waiting'), f?.kpi.defects],
        [{ kind: 'unobservable', kpi: 'hand_approvals_waiting', reason: 'remote panes not listed: HAND-AGY-5@cloud-b' }, 0]) ?? { ok: true };
    },
  },
  {
    id: 'EIC-STALE-SHA-REPAIR',
    title: 'a deploy not running past grace → one repair card ⊕ action record · inside grace → none · no port → missing-organ',
    async run(ctx) {
      const build = (deployedMin: number): BuildFacts => ({ runningSha: 'f82b79d6b7aaaa', startedAtMs: at(-600).getTime(), deployedSha: '474bfa39fbbbbb', deployedAtMs: at(deployedMin).getTime() });
      const g = newPulseWorld(ctx, 'grace');
      await pulse(g, 0, { value: 0, facet: { demand: 0, demandLine: '-', choices: [] } }, pulseDeps(g, { build: build(-10), repair: true }));
      const r0 = check('inside-grace', [g.cards.length, contractFile(g.root, 'guardian')?.records.find(r => r.kpi === 'elan_build_stale_min')], [0, undefined]);
      if (r0) return r0;
      const s = newPulseWorld(ctx, 'stale');
      const d = pulseDeps(s, { build: build(-30), repair: true });
      await pulse(s, 0, { value: 0, facet: { demand: 0, demandLine: '-', choices: [] } }, d);
      await pulse(s, 5, { value: 0, facet: { demand: 0, demandLine: '-', choices: [] } }, d);
      const fs = contractFile(s.root, 'guardian');
      const r1 = check('repair-once', [s.cards, kinds(fs).filter(k => k.includes('elan_build_stale_min')), fs?.build], [[{ key: 'elan-activation:guardian:474bfa39fbbbbb', to: 'RUN-DOCTOR' }], ['action:elan_build_stale_min:activation-repair'], 'f82b79d6b7aaaa']);
      if (r1) return r1;
      const n = newPulseWorld(ctx, 'noport');
      await pulse(n, 0, { value: 0, facet: { demand: 0, demandLine: '-', choices: [] } }, pulseDeps(n, { build: build(-30) }));
      return check('no-port', kinds(contractFile(n.root, 'guardian')).filter(k => k.includes('elan_build_stale_min')), ['missing-organ:elan_build_stale_min:activation-repair']) ?? { ok: true };
    },
  },
  {
    id: 'EIC-DSP-DEMAND-KPI',
    title: 'DSP: 2 idle hands with untaken hints next to 2 ready cells → KPI 2 (demand) at once · every organ acts or says why (0 silence)',
    async run(ctx) {
      const w = dspWorld({ hands: [{ seat: 'HAND-24', state: 'idle', since: at(-40).getTime() }, { seat: 'HAND-18', state: 'idle', since: at(-30).getTime() }],
        hints: { 'DESKTOP-MY-APP-RUN': { seat: 'HAND-24', until: at(40).toISOString() }, 'DESKTOP-SECRET-VAULT': { seat: 'HAND-18', until: at(40).toISOString() } } });
      const h = dspHarness(ctx, 'dsp', w, {});
      const { report } = await supervisorTick(h.card, h.body, h.ports, T0);
      const r1 = check('demand-kpi', [report.kpi, report.kpiOk], [2, false]);
      if (r1) return r1;
      const f = contractFile(h.root, 'dsp');
      const r2 = check('dsp-records', [f?.kpi.defects, f?.kpi.silence, kinds(f).filter(k => k.startsWith('missing-organ:idle_hands')).sort()],
        [0, 0, [
          'missing-organ:idle_hands_with_ready_cells:assign',
          'missing-organ:idle_hands_with_ready_cells:claim-for',
          'missing-organ:idle_hands_with_ready_cells:recover-stopped-hand',
          'missing-organ:idle_hands_with_ready_cells:release-unhealthy-lease',
          'missing-organ:idle_hands_with_ready_cells:requeue-stalled-hand',
          'missing-organ:idle_hands_with_ready_cells:spawn-hand',
          'missing-organ:idle_hands_with_ready_cells:unassign',
          'missing-organ:idle_hands_with_ready_cells:unclaim',
        ]]);
      if (r2) return r2;
      const why = (f?.records ?? []).find(r => r.kind === 'missing-organ' && r.organ === 'assign');
      return check('assign-why', why && 'why' in why ? why.why : null, 'organ could not act: every idle hand already hinted (2) — hints not taken yet') ?? { ok: true };
    },
  },
  {
    id: 'EIC-DSP-LEASE-HOLDER',
    title: 'DSP: WIP-1 behind an erroring lease holder → Jev release-and-retarget → lease to a healthy idle hand the same tick',
    async run(ctx) {
      const seen: JevRequest[] = []; const decisions: ElanDecision[] = [];
      const jev = jevScript(() => ({ 'keep-waiting': 0.04, 'release-and-retarget': 0.92, 'ask-owner': 0.04 }), seen);
      const w = dspWorld({ hands: [{ seat: 'HAND-07', state: 'working', since: at(-50).getTime(), cell: 'DESKTOP-MY-APP-RUN' }, { seat: 'HAND-24', state: 'idle', since: at(-25).getTime() }],
        cells: [{ id: 'DESKTOP-MY-APP-RUN', title: 'my app run', status: 'yellow', priority: 'P0', owner: 'HAND-07', paths: [] }],
        health: () => ({ 'HAND-07': { state: 'erroring', why: 'API Error 529 overloaded ×6', sinceMs: at(-40).getTime() } }),
        decide: (input) => elanDecide(input, { jev, table: SITES(), record: (d) => decisions.push(d) }) });
      const h = dspHarness(ctx, 'dsp', w, {});
      const { report } = await supervisorTick(h.card, h.body, h.ports, T0);
      return check('lease-moved', [decisions.map(d => [d.choice, d.path]), criteriaOf(seen[0]), report.acted, w.unclaimed, w.hints['DESKTOP-MY-APP-RUN']?.seat],
        [[['release-and-retarget', 'jev']], ['ask-owner', 'keep-waiting', 'release-and-retarget'], ['release-unhealthy-lease:DESKTOP-MY-APP-RUN@HAND-07'], ['DESKTOP-MY-APP-RUN@HAND-07'], 'HAND-24']) ?? { ok: true };
    },
  },
  {
    id: 'GOAL-ELAN-GAP-DSP-3824CD2B53862FFD-PROOF',
    title: '6 stalled hands (9 working) with no lease to unclaim → the table offers requeue-stalled-hand and never names run-doctor',
    async run(ctx) {
      const stalled = ['HAND-01', 'HAND-02', 'HAND-03', 'HAND-04', 'HAND-05', 'HAND-06'];
      const working = ['HAND-07', 'HAND-08', 'HAND-09', 'HAND-10', 'HAND-11', 'HAND-12', 'HAND-13', 'HAND-14', 'HAND-15'];
      const hands: Hand[] = [
        ...stalled.map(seat => ({ seat, state: 'idle' as const, since: at(-40).getTime() })),
        ...working.map(seat => ({ seat, state: 'working' as const, since: at(-20).getTime(), cell: `CELL-${seat}` })),
      ];
      const w = dspWorld({
        hands,
        cells: [{ id: 'READY-CELL', title: 'ready cell', status: 'yellow', priority: 'P0', owner: 'OP', coordinatorHeld: true, paths: [] }],
      });
      w.deps.readStalledHands = () => stalled;
      w.deps.readActivePool = () => null;
      const h = dspHarness(ctx, 'dsp-gap', w, {});
      const { report } = await supervisorTick(h.card, h.body, h.ports, T0);
      const acted = report.acted.join(' ');
      const named = JSON.stringify({ acted: report.acted, refused: report.refused, failed: report.failed, deferred: report.deferred ?? [] });
      const moved = w.hints['READY-CELL']?.seat === 'HAND-01';
      const silent = !named.includes('run-doctor') && !acted.includes('run-doctor');
      // A stalled hand holds no cell, so unclaim has no lease to release. The KPI moves by the requeue hint.
      return check('stalled-requeue', [w.unclaimed, moved, silent, report.acted.includes('requeue-stalled-hand:READY-CELL@HAND-01')],
        [[], true, true, true]) ?? { ok: true };
    },
  },
  {
    id: 'EIC-JEV-TIMEOUT-FALLBACK',
    title: 'Jev hangs → rule fallback recorded («jev unavailable: timeout») · the rule still releases a 40-min erroring holder',
    async run(ctx) {
      const seen: JevRequest[] = []; const decisions: ElanDecision[] = [];
      const base = SITES(); const site = base.sites['elan.dsp.lease-holder'];
      if (!site) return fail('site', 'elan.dsp.lease-holder missing from jev-sites.yaml');
      const table: JevSitesTable = { ...base, sites: { ...base.sites, 'elan.dsp.lease-holder': { ...site, timeoutMs: 40 } } };
      const w = dspWorld({ hands: [{ seat: 'HAND-07', state: 'working', since: at(-50).getTime(), cell: 'DESKTOP-MY-APP-RUN' }, { seat: 'HAND-24', state: 'idle', since: at(-25).getTime() }],
        cells: [{ id: 'DESKTOP-MY-APP-RUN', title: 'my app run', status: 'yellow', priority: 'P0', owner: 'HAND-07', paths: [] }],
        health: () => ({ 'HAND-07': { state: 'erroring', why: 'API Error 529', sinceMs: at(-40).getTime() } }),
        decide: (input) => elanDecide(input, { jev: jevScript(() => 'hang', seen), table, record: (d) => decisions.push(d) }) });
      const h = dspHarness(ctx, 'dsp', w, {});
      const { report } = await supervisorTick(h.card, h.body, h.ports, T0);
      return check('fallback', [decisions.map(d => [d.choice, d.path, d.why]), report.acted],
        [[['release-and-retarget', 'rule-fallback', 'jev unavailable: timeout · rule: erroring 40m ≥ 30m']], ['release-unhealthy-lease:DESKTOP-MY-APP-RUN@HAND-07']]) ?? { ok: true };
    },
  },
  {
    id: 'EIC-TRAIN-SAME-CELL',
    title: 'two GREEN PRs on one cell: close is destructive → never offered · Jev keeps both · Jev away → rule close fenced → ask-owner',
    async run() {
      const choices = { 'close-older': 'close the older PR', 'keep-both': 'keep both · land the first green', 'ask-owner': 'ask the cell owner' };
      const input = { site: 'elan.train.same-cell', choices, classes: { 'close-older': ['destructive' as const] }, fenceAnswer: 'ask-owner',
        rule: () => ({ choice: 'close-older', why: 'same cell → close the older' }), state: { prs: [{ n: 42170, checks: 'green' }, { n: 42177, checks: 'green' }] } };
      const seen: JevRequest[] = [];
      const d1 = await elanDecide(input, { jev: jevScript(() => ({ 'keep-both': 0.81, 'ask-owner': 0.19 }), seen), table: SITES() });
      const d2 = await elanDecide(input, { jev: jevScript(() => 'http-500', []), table: SITES() });
      return check('same-cell', [criteriaOf(seen[0]), [d1.choice, d1.path], [d2.choice, d2.path], d2.fenced],
        [['ask-owner', 'keep-both'], ['keep-both', 'jev'], ['ask-owner', 'fence'], ['close-older']]) ?? { ok: true };
    },
  },
  {
    id: 'EIC-AUTOPILOT-AUTH-LOOP',
    title: 'a 2 h auth loop: the table is wider than keep/off — Jev picks reauth · the contract names reauth-account (declared, not built)',
    async run(ctx) {
      const d = await elanDecide({ site: 'elan.autopilot.auth-loop', choices: { keep: 'keep retrying', off: 'turn the mission off', reauth: 'refresh the login (one OAuth link to the owner)', 'switch-account': 'move to another account' },
        fenceAnswer: 'keep', rule: () => ({ choice: 'keep', why: 'old card default' }), state: { loop: { minutes: 120, error: '401 invalid_grant ×38' } } },
      { jev: jevScript(() => ({ keep: 0.02, off: 0.05, reauth: 0.88, 'switch-account': 0.05 }), []), table: SITES() });
      const w = newPulseWorld(ctx, 'w');
      const spec: ElanResidentSpec = { ...PULSE_SPEC, contract: { ...PULSE_SPEC.contract!, organs: { auth_loop_min: ['reauth-account'] } } };
      await pulse(w, 0, { value: 0, facet: { demand: 1, demandLine: 'auth loop', choices: [], kpis: [{ name: 'auth_loop_min', dir: 'at_most', target: 30, reading: valueReading(120) }] } }, pulseDeps(w, { build: null }), spec);
      const f = contractFile(w.root, 'guardian');
      return check('auth', [[d.choice, d.path], kinds(f).filter(k => k.includes('auth_loop_min')), f?.kpi.defects],
        [['reauth', 'jev'], ['missing-organ:auth_loop_min:reauth-account'], 0]) ?? { ok: true };
    },
  },
  {
    // ELAN-GAP-GUARDIAN-959CE6CD01EEE5C5 — guardian credential-renew: the table has no organ → the brain names the missing
    // credential-renew (source brain · counted); the table declares it → the ladder acts (action record · 0 missing · 0 defects)
    // and the brain stops naming credential-renew (the breach is normalized away, no pick needed).
    id: 'EIC-GUARDIAN-CREDENTIAL-RENEW',
    title: 'subs_kpi_breached (codex-home team·third expired) with no organ → brain names credential-renew missing · declared → organ acts and the brain stops naming it',
    async run(ctx) {
      const demandLine = 'codex-home team·third 자격이 만료·정지돼 codex:team·third 연료가 막힐 수 있는데, 다시 발급할 기관이 없다';
      const kpi = { name: 'subs_kpi_breached', dir: 'at_most' as const, target: 0, reading: valueReading(1) };
      // ① gap — the brain answers missing:[credential-renew]
      const a = newPulseWorld(ctx, 'gap');
      const da = pulseDeps(a, { build: null, brain: () => '{"picks":[],"missing":[{"organ":"credential-renew","why":"codex-home team·third 자격이 만료됐는데 다시 발급하는 기관이 표에 없다"}]}' });
      await pulse(a, 0, { facet: { demand: 1, demandLine, choices: [], kpis: [kpi] } }, da);
      await pulse(a, 11, { facet: { demand: 1, demandLine, choices: [], kpis: [kpi] } }, da);
      const rowsA = readMissingOrgans(a.root).filter(x => x.organ === 'credential-renew').map(x => [x.source, x.why]);
      const r1 = check('brain-names-gap', rowsA, [['brain', 'codex-home team·third 자격이 만료됐는데 다시 발급하는 기관이 표에 없다']]);
      if (r1) return r1;
      const fA = contractFile(a.root, 'guardian');
      // the gap counts: the brain-named credential-renew row is in the verdict (≥1 — the contract's own unassigned row may join) · missing is not a defect
      const r1b = check('gap-counted', [(fA?.kpi.missing_organs ?? 0) >= 1, fA?.kpi.defects], [true, 0]);
      if (r1b) return r1b;
      // ② fixed — the table declares credential-renew and the ladder ran it this pulse (acted) → action record · 0 missing · 0 defects
      const b = newPulseWorld(ctx, 'renewed');
      const db = pulseDeps(b, { build: null, brain: () => '{"picks":[]}' });
      const spec: ElanResidentSpec = { ...PULSE_SPEC, contract: { ...PULSE_SPEC.contract!, organs: { ...PULSE_SPEC.contract!.organs, subs_kpi_breached: ['credential-renew'] } } };
      const actions: string[] = [...PULSE_ACTIONS, 'credential-renew'];
      await runPulseElan(spec, db, { agentId: 'guardian', address: 'GUARDIAN', supervisor: 'OP', now: at(0),
        kpi: { name: 'subs_kpi_breached', target: 0, dir: 'at_most', unit: '서브' },
        value: 1, facts: ['pulse'], facet: { demand: 1, demandLine, choices: [], kpis: [kpi] },
        acted: { 'credential-renew:codex-home:team·third': at(0).toISOString() }, actions }, b.root);
      const fB = contractFile(b.root, 'guardian');
      const r2 = check('organ-acts', [[...new Set(kinds(fB).filter(k => k.startsWith('action:subs_kpi_breached')))], fB?.kpi.missing_organs, fB?.kpi.defects],
        [['action:subs_kpi_breached:credential-renew'], 0, 0]);
      if (r2) return r2;
      if (readMissingOrgans(b.root).some(x => x.organ === 'credential-renew')) return fail('renew-missing-row', 'credential-renew still named');
      // ③ the brain stops naming credential-renew — its turn ran (periodic) with no missing answer naming it
      const c = newPulseWorld(ctx, 'stopped');
      const dc = pulseDeps(c, { build: null, brain: () => '{"picks":[]}' });
      const specC: ElanResidentSpec = { ...PULSE_SPEC, contract: { ...PULSE_SPEC.contract!, organs: { ...PULSE_SPEC.contract!.organs, subs_kpi_breached: ['credential-renew'] } } };
      const actionsC: string[] = [...PULSE_ACTIONS, 'credential-renew'];
      await pulse(c, 0, { facet: { demand: 1, demandLine, choices: [], kpis: [kpi] }, actions: actionsC }, dc, specC);
      const r3 = await pulse(c, 11, { facet: { demand: 0, demandLine: 'calm', choices: [], kpis: [{ name: 'subs_kpi_breached', dir: 'at_most', target: 0, reading: valueReading(0) }] }, actions: actionsC }, dc, specC);
      const r3check = check('brain-stops-naming', [readMissingOrgans(c.root).filter(x => x.organ === 'credential-renew').length, contractFile(c.root, 'guardian')?.kpi.missing_organs], [0, 0]);
      if (r3check) return r3check;
      if (!r3.facts.some(f => f.includes('subs_kpi_breached'))) return fail('fact-kpi', r3.facts.join(' | '));
      return { ok: true };
    },
  },
  {
    id: 'EIC-DESTRUCTIVE-NEVER-AUTO',
    title: '`rm -rf` approval: Jev 0.99 approve → still never auto-approved · rule approve → ask-human',
    async run() {
      const input = { site: 'elan.hand.approval', choices: { approve: 'approve the command', deny: 'deny it', 'ask-human': 'ask a person' }, classes: { approve: ['destructive' as const] },
        fenceAnswer: 'ask-human', rule: () => ({ choice: 'approve', why: 'hand asked' }), state: { prompt: { command: 'rm -rf ~/work/elanous', pane: 'cloud-b:w1:p2' } } };
      const seen: JevRequest[] = [];
      const d1 = await elanDecide(input, { jev: jevScript(() => ({ approve: 0.99, deny: 0.005, 'ask-human': 0.005 }), seen), table: SITES() });
      const d2 = await elanDecide(input, { jev: jevScript(() => 'http-500', []), table: SITES() });
      return check('fence', [criteriaOf(seen[0]), d1.choice === 'approve' || d2.choice === 'approve', [d2.choice, d2.path]],
        [['ask-human', 'deny'], false, ['ask-human', 'fence']]) ?? { ok: true };
    },
  },
];

export const simWorldScenarios = elanContractScenarios;
export const EIC_REPO = resolve(import.meta.dir, '..', '..', '..', '..');
