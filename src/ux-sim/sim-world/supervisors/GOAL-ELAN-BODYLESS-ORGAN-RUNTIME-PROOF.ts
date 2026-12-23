// GOAL-ELAN-BODYLESS-ORGAN-RUNTIME-PROOF (OP 12-19 · cell ELAN-BODYLESS-ORGAN-RUNTIME) — the shared resident runtime turns an organless
// breach and a blind KPI into owned ladder rows, on the shipped DSP elan spec and action ids (the live organ pass · the live ladder).
// S: 12-19 12:00 DSP named the stage KPI conductor_feature_queue «missing» every brain turn (decision rejected · act 0) · BRD read «?».
// C: an organless breach and a KPI with no value ended the tick as a repeated name or silence.
// Q: does the live organ pass, on a broken stage line and a blind KPI, put down one owned row each — and without the ladder port fall
//    back to the old honest `:unassigned` row (repair off = RED)?
// A: core — stage conductor_feature_queue 11 < 15 → one row DSP → GUARDIAN → OP · contract action via rx-ladder · 0 `:unassigned` ·
//    edge — the primary KPI null 3 ticks → one observation-defect row to FED-AUDITOR, climbed to GUARDIAN on tick 3, verified on a value ·
//    universe — the synthetic stage reading enters the real withElanOrgans entry · repair off (no ladder port) → `:unassigned` back.
// No shadow mode — the organ pass and the ladder are the live code; only the LLM and the stage reading are synthetic.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { lintAgentDir } from '../../../loop-agent/v3/agent-yaml.js';
import { loadCard } from '../../../loop-agent/card.js';
import type { AgentBody } from '../../../loop-agent/runtime.js';
import { loadElanLedgerPolicy, readRx, rxPath } from '../../../kit/elan-ledger/index.js';
import { valueReading, withElanOrgans, type ElanContractFile, type ElanOrganDeps, type ElanResidentSpec } from '../../../kit/elan-resident/index.js';
import { LADDER_ORGAN, liveLadder } from '../../../kit/elan-resident/ladder.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioContext, type SimWorldScenarioOutcome } from '../types.js';

const T0 = Date.parse('2026-12-19T00:00:00.000Z');
const MIN = 60_000; // one minute in ms (the scene clock unit)
const at = (m: number): Date => new Date(T0 + m * MIN);
const REPO = join(import.meta.dir, '../../../..');

function dsp(): { spec: ElanResidentSpec; actions: string[] } {
  const c = lintAgentDir(join(REPO, 'graphs/loop-agents/dsp'), { triggersDir: join(REPO, 'graphs/triggers') }).compiled;
  if (!c) throw new Error('dsp agent.yaml does not compile');
  // biome-ignore lint/suspicious/noExplicitAny: the compiled elan block is the resident spec
  const spec = (c as any).elan as ElanResidentSpec;
  return { spec, actions: [...c.actions.map(a => a.id), ...Object.keys(spec.contract?.graphOrgans ?? {})] };
}
const body = (actions: readonly string[], kpi: () => number | null): AgentBody => ({
  observe: () => ({ kpi: kpi(), subjects: [], facts: ['sim'], elan: { demand: 0, demandLine: 'sim', choices: [], kpis: [] } }) as never,
  plan: () => [],
  actions: Object.fromEntries(actions.map(a => [a, { describe: a, run: () => ({ ok: true, line: 'ok' }) }])),
});
const stage = (v: number) => () => ({ rows: [{ kpi: { name: 'conductor_feature_queue', dir: 'at_least' as const, target: 15, reading: valueReading(v) }, breached: v < 15 }],
  breaches: v < 15 ? [`contract-breach: 계약 위반 — supply 단계 conductor_feature_queue ${v} (계약 ≥15 · 주인 DSP)`] : [], line: `supply ${v}/15` });

async function tick(root: string, ladder: boolean, kpi: () => number | null, stageV: number | null, state: { acted: Record<string, string>; marks: Record<string, string> }, now: Date, contracts: ElanContractFile[], mapped = false) {
  const { spec, actions } = dsp();
  const residentSpec = mapped ? { ...spec, contract: { ...spec.contract!, organs: { ...spec.contract!.organs, conductor_feature_queue: ['assign'] } } } : spec;
  const deps: ElanOrganDeps = {
    agentId: 'dsp', existence: 'DSP 엘란', build: () => null, brain: () => ({ async complete() { return { model: 'sim', text: '{"picks":[],"missing":[]}' }; } }),
    contract: { write: f => { contracts.push(f); }, missing: () => undefined, measureOwner: () => null, ...(ladder ? { ladder: liveLadder(root) } : {}) },
    receipt: () => undefined, repair: () => 1, owners: () => ['OP', 'DSP', 'GUARDIAN', 'FED-AUDITOR'],
    ...(stageV === null ? {} : { stageContract: stage(stageV) }),
  };
  return withElanOrgans(body(actions, kpi), residentSpec, deps).observe({ now, card: loadCard('dsp'), state, recall: null, level: 'live' } as unknown as Parameters<AgentBody['observe']>[0]);
}
const rows = (root: string) => readRx(rxPath(root, 'organ', { organ: LADDER_ORGAN }, loadElanLedgerPolicy()));
const fail = (what: string, got: unknown): SimWorldScenarioOutcome => simWorldFailure(`${what} — got ${JSON.stringify(got).slice(0, 400)}`, 'elan-bodyless');

async function scene(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  // core: a broken stage line with no organ → one owned ladder row · the contract acts via rx-ladder
  const core = join(ctx.universeRoot, 'core'); mkdirSync(core, { recursive: true });
  const cc: ElanContractFile[] = []; const s1 = { acted: {}, marks: {} };
  await tick(core, true, () => 0, 11, s1, at(0), cc);
  await tick(core, true, () => 0, 11, s1, at(5), cc);
  const r1 = rows(core).filter(r => r.kpi === 'conductor_feature_queue');
  ctx.recorder.event('core', { rows: r1.map(r => [r.actor, r.status, r.succession]) });
  if (r1.length !== 1 || r1[0]!.actor !== 'DSP' || r1[0]!.succession[0] !== 'GUARDIAN') return fail('one row DSP → GUARDIAN', r1);
  const recs = cc.flatMap(c => c.records as ReadonlyArray<Record<string, unknown>>);
  if (recs.some(r => r.kind === 'missing-organ' && String(r.organ).startsWith('conductor_feature_queue'))) return fail('no missing conductor_feature_queue', recs);
  if (!recs.some(r => r.kind === 'action' && r.organ === 'rx-ladder')) return fail('contract act via rx-ladder', recs);
  // A stage with an executable mapped organ must not be prescribed as bodyless.
  const owned = join(ctx.universeRoot, 'owned'); mkdirSync(owned, { recursive: true });
  await tick(owned, true, () => 0, 11, { acted: {}, marks: {} }, at(0), [], true);
  const ownedRows = rows(owned).filter(r => r.kpi === 'conductor_feature_queue');
  if (ownedRows.length) return fail('executable organ has no bodyless prescription', ownedRows);
  // edge: the primary KPI blind 3 ticks → one observation-defect row (ownerless → FED-AUDITOR) · climbs on tick 3 · verified on a value
  const edge = join(ctx.universeRoot, 'edge'); mkdirSync(edge, { recursive: true });
  const s2 = { acted: {}, marks: {} }; let v: number | null = null; const ce: ElanContractFile[] = [];
  for (const m of [0, 1, 2]) await tick(edge, true, () => v, null, s2, at(m), ce);
  const kpi = loadCard('dsp').kpi.name;
  const b = rows(edge).filter(r => r.kpi === kpi);
  ctx.recorder.event('edge', { rows: b.map(r => [r.actor, r.status]) });
  if (b.length !== 1 || b[0]!.actor !== 'GUARDIAN' || b[0]!.status !== 'handoff') return fail('blind row FED-AUDITOR climbed to GUARDIAN on tick 3', b);
  v = 0; await tick(edge, true, () => v, null, s2, at(3), ce);
  if (rows(edge).filter(r => r.kpi === kpi)[0]?.status !== 'verified') return fail('a value closes the blind row', rows(edge));
  // A resident without either a contract or a facet must still record and close a blind primary KPI.
  const bare = join(ctx.universeRoot, 'bare'); mkdirSync(bare, { recursive: true });
  let bareValue: number | null = null;
  let sameNameStage = false;
  const bareBody: AgentBody = {
    observe: () => ({ kpi: bareValue, subjects: [], facts: [] }) as never,
    plan: () => [], actions: {},
  };
  const bareSpec = { ...dsp().spec, contract: undefined };
  const bareDeps: ElanOrganDeps = {
    agentId: 'dsp', existence: 'DSP', brain: () => null,
    contract: { write: () => undefined, missing: () => undefined, measureOwner: () => null, ladder: liveLadder(bare) },
    stageContract: () => sameNameStage ? { rows: [{ kpi: { name: kpi, dir: 'at_least', target: 1, reading: valueReading(9) }, breached: false }], breaches: [], line: 'stage' } : null,
  };
  const bareResident = withElanOrgans(bareBody, bareSpec, bareDeps);
  const bareState = { acted: {}, marks: {} };
  const bareTick = (now: Date) => bareResident.observe({ now, card: loadCard('dsp'), state: bareState, recall: null, level: 'live' } as unknown as Parameters<AgentBody['observe']>[0]);
  await bareTick(at(0));
  const opened = rows(bare).filter(r => r.kpi === kpi);
  if (opened.length !== 1 || opened[0]!.status !== 'open') return fail('bare resident opens a blind row', opened);
  sameNameStage = true;
  await bareTick(at(1));
  const blind = rows(bare).filter(r => r.kpi === kpi);
  if (blind.length !== 1 || blind[0]!.status !== 'open') return fail('stage value cannot close the blind primary row', blind);
  bareValue = 0;
  await bareTick(at(2));
  const recovered = rows(bare).filter(r => r.kpi === kpi);
  if (recovered.length !== 1 || recovered[0]!.status !== 'verified') return fail('bare resident closes the blind row', recovered);
  // repair off: no ladder port → the old honest `:unassigned` row comes back (RED without the runtime repair)
  const off = join(ctx.universeRoot, 'off'); mkdirSync(off, { recursive: true });
  const co: ElanContractFile[] = [];
  await tick(off, false, () => 0, 11, { acted: {}, marks: {} }, at(0), co);
  const offRecs = co.flatMap(c => c.records as ReadonlyArray<Record<string, unknown>>);
  ctx.recorder.event('repair-off', { unassigned: offRecs.filter(r => r.organ === 'conductor_feature_queue:unassigned').length });
  if (!offRecs.some(r => r.kind === 'missing-organ' && r.organ === 'conductor_feature_queue:unassigned') || rows(off).length) return fail('repair off → :unassigned · no row', offRecs);
  // With no ladder, a bodyless organ remains visible to the brain and its missing report survives.
  const { spec: offSpec, actions: offActions } = dsp();
  const ghostSpec = { ...offSpec, contract: { ...offSpec.contract!, organs: { ...offSpec.contract!.organs, ghost_metric: ['ghost-organ'] } } };
  const prompts: string[] = []; const missingContracts: ElanContractFile[] = [];
  const offBody = withElanOrgans(body(offActions, () => 0), ghostSpec, {
    agentId: 'dsp', existence: 'DSP', stageContract: stage(11),
    brain: () => ({ async complete(_system, user) { prompts.push(user); return { model: 'sim', text: '{"picks":[],"missing":[{"organ":"ghost-organ","why":"not built"}]}' }; } }),
    contract: { write: f => { missingContracts.push(f); }, missing: () => undefined, measureOwner: () => null },
    receipt: () => undefined, repair: () => 1, owners: () => ['DSP', 'OP'],
  });
  await offBody.observe({ now: at(0), card: loadCard('dsp'), state: { acted: {}, marks: {} }, recall: null, level: 'live' } as unknown as Parameters<AgentBody['observe']>[0]);
  if (!prompts.some(p => p.includes('ghost-organ'))) return fail('no ladder keeps the idle organ in the brain input', prompts);
  const missingRows = missingContracts.flatMap(c => c.records as ReadonlyArray<Record<string, unknown>>);
  if (!missingRows.some(r => r.kind === 'missing-organ' && r.organ === 'ghost-organ')) return fail('no ladder keeps the brain missing report', missingRows);
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'GOAL-ELAN-BODYLESS-ORGAN-RUNTIME-PROOF', title: '엘란 공용 런타임 — 기관 없는 위반·눈먼 KPI → 주인 있는 처방 사다리 행 · 수리 끄면 :unassigned', run: scene },
];
