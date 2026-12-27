// ELAN-BODYLESS-ORGAN-RUNTIME (OP 12-19 12:0x «구조적인 문제 · BRD·DSP 점검 · TC 몸없는 사건 다 고쳐지지 않았나»).
// S: 12-19 12:00 live — TC named scale-dispatch «missing» 98 min (acted 0) · DSP named the stage KPI conductor_feature_queue · RUN-DOCTOR
//    the stage «implement» · GUARDIAN four organs · BRD read pickable_per_idle «?» → «대상 0 · 행동 0/0».
// C: the shared resident runtime showed the brain organs this body cannot run and let a KPI with no value end the tick quietly.
// Q: on the shipped definitions, does a bodyless organ / an organless breach become one owned ladder row, and a blind KPI an
//    observation-defect row that climbs — with the repair off, the old missing rows come back?
// A: scenes on the shipped agent.yaml of TC (through the real listed entry runListedTick) · DSP · RUN-DOCTOR · GUARDIAN (the resident
//    organ pass withElanOrgans on the shipped elan spec and action ids) · BRD (the rights-turn body) · the live ladder on a temp root.
//   TC          the pre-#48192 line (capsule_reassignments → scale-dispatch) · 3 ticks → no prompt shows scale-dispatch idle · 0 missing
//               scale-dispatch · one lint card `contract-bodyless-organ` to COS · a NEW bodyless organ in the yaml → its own lint card (RED)
//   DSP         stage line conductor_feature_queue 11 < 15 → one ladder row (DSP → GUARDIAN → OP) · contract act via rx-ladder · 0 `:unassigned`
//   RUN-DOCTOR  no contract · stage capsules 3 < 6 → one row · the brain prompt lists the laddered breach · +61 min → the row climbs to GUARDIAN
//   GUARDIAN    pre-#48214 host_load_per_cpu (declared []) 2.21 > 1.5 → one row GUARDIAN → OP · no lint (every organ has a body)
//   BLIND       DSP primary KPI null 3 ticks → one row to FED-AUDITOR (ownerless) · tick 3 climbs to GUARDIAN · a value → verified
//   BRD         candidates.json missing → «pickable_per_idle 모름 — <reason>» ⊕ one observation-defect row · a snapshot → closed
//   REPAIR-OFF  the TC organs unrouted → missing scale-dispatch (RED) · DSP without the ladder port → `conductor_feature_queue:unassigned` (RED)
// No shadow mode — the walk, the organ pass and the ladder are the live code; only the LLM, the mail port and the world files are stubs.
import { afterEach, describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { lintAgentDir } from '../../loop-agent/v3/agent-yaml.js';
import { elanOrganObserveWith, type KindRunner } from '../../loop-agent/v3/kind-runners.js';
import { runListedTick } from '../../loop-agent/v3/listed-tick.js';
import { loadCard } from '../../loop-agent/card.js';
import type { AgentBody } from '../../loop-agent/runtime.js';
import { createRightsTurnBody, rightsTurnSpecOf, type RightsTurnDeps } from '../../loop-agent/v3/rights-turn-kind.js';
import { supplySnapshotWhy } from '../../loop-agent/v3/rights-turn-supply.js';
import { loadRights } from '../agent-rights/index.js';
import { budget } from '../tick-clock/index.js';
import { loadOrgans } from '../elan-organ/spec.js';
import { loadElanLedgerPolicy, readRx, rxPath } from '../elan-ledger/index.js';
import { blindEntries, contractlessKpis, evaluateContract, sweepRead, routeBodyless, valueReading, withElanOrgans, type ContractKpi, type ElanContractFile, type ElanOrganDeps, type ElanResidentSpec } from './index.js';
import { LADDER_ORGAN, liveLadder } from './ladder.js';

const T0 = new Date('2026-12-19T00:00:00.000Z');
// 출처: #48201 — 이 PR 이 정한 값 그대로(착지 자동 수리 · NUMGUARD)
const MIN = 60_000; // one minute in ms (the test clock unit)
const at = (m: number): Date => new Date(T0.getTime() + m * MIN);
const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });
const tmp = (tag: string): string => { const r = mkdtempSync(join(tmpdir(), `elan-bodyless-${tag}-`)); roots.push(r); return r; };
const AGENTS = join(import.meta.dir, '../../../graphs/loop-agents');
type Compiled = NonNullable<ReturnType<typeof lintAgentDir>['compiled']>;
const shippedCache = new Map<string, Compiled>();
const shipped = (agent: string): Compiled => {
  const hit = shippedCache.get(agent);
  if (hit) return hit;
  const c = lintAgentDir(join(AGENTS, agent), { triggersDir: join(import.meta.dir, '../../../graphs/triggers') }).compiled;
  if (!c) throw new Error(`${agent} agent.yaml does not compile`);
  shippedCache.set(agent, c);
  return c;
};
const cachedOrgans = loadOrgans().flatMap(x => (x.spec ? [x.spec] : []));
// biome-ignore lint/suspicious/noExplicitAny: the compiled shape is read only at its elan.contract.organs path
const organsOf = (c: Compiled): Record<string, string[]> => (c as any).elan?.contract?.organs ?? {};
const ladderRows = (root: string) => readRx(rxPath(root, 'organ', { organ: LADDER_ORGAN }, loadElanLedgerPolicy()));
const ANSWER = JSON.stringify({ picks: [], missing: [] });

interface Seen { users: string[]; contracts: ElanContractFile[]; lints: Array<{ key: string; to: string }> }
const fresh = (): Seen => ({ users: [], contracts: [], lints: [] });
const organDeps = (agent: string, root: string, seen: Seen, ladder = true): ElanOrganDeps => ({
  agentId: agent, existence: `${agent} 엘란`, build: () => null,
  brain: () => ({ async complete(_system: string, user: string) { seen.users.push(user); return { model: 'stub-apex', text: ANSWER }; } }),
  contract: { write: f => { seen.contracts.push(f); }, missing: () => undefined, lint: (key, to) => { seen.lints.push({ key, to }); return seen.lints.length; },
    measureOwner: () => null, ...(ladder ? { ladder: liveLadder(root) } : {}) },
  receipt: () => undefined, repair: () => 1, owners: () => ['OP', 'TC', 'GUARDIAN', 'DSP', 'RUN-DOCTOR', 'COS', 'FED-AUDITOR'],
});
const records = (seen: Seen) => seen.contracts.flatMap(c => c.records as ReadonlyArray<Record<string, unknown>>);
const missingNamed = (seen: Seen, s: string): number => records(seen).filter(r => r.kind === 'missing-organ' && String(r.organ).includes(s)).length;
const idleSection = (user: string): string => { const i = user.indexOf('## 지금 대상이 없는 기관'); if (i < 0) return ''; const j = user.indexOf('\n## ', i + 3); return user.slice(i, j > 0 ? j : undefined); };

// ── TC through the real listed entry (the #48192 world: 230 TC yellow cells on an uncut board) ──
function tcWorld(): string {
  const root = tmp('tc');
  mkdirSync(join(root, 'release'), { recursive: true });
  const db = new Database(join(root, 'release', 'features.sqlite'));
  db.exec(`CREATE TABLE features (id TEXT PRIMARY KEY, title TEXT NOT NULL, owner TEXT, kind TEXT, created_at TEXT NOT NULL);
    CREATE TABLE assignments (feature_id TEXT NOT NULL, version TEXT NOT NULL, status TEXT NOT NULL, owner TEXT, updated_at TEXT NOT NULL, updated_by TEXT NOT NULL, priority TEXT, PRIMARY KEY(feature_id, version));
    CREATE TABLE release_schedules (version TEXT PRIMARY KEY, cut_at TEXT NOT NULL, updated_at TEXT NOT NULL, updated_by TEXT NOT NULL);`);
  db.run(`INSERT INTO release_schedules VALUES ('0.4.20', '2026-12-20T19:00:00.000Z', '2026-12-10T00:00:00.000Z', 'sim')`);
  db.exec('BEGIN');
  for (let i = 0; i < 230; i++) {
    const id = `TC-WAIT-${String(i).padStart(3, '0')}`; const since = at(-200 + i % 60).toISOString();
    db.run('INSERT INTO features VALUES (?, ?, ?, NULL, ?)', [id, id, 'TC', since]);
    db.run('INSERT INTO assignments VALUES (?, ?, ?, NULL, ?, ?, ?)', [id, '0.4.20', 'yellow', since, 'sim', 'P1']);
  }
  db.exec('COMMIT');
  db.close();
  return root;
}
async function tcTick(root: string, now: Date, seen: Seen, compiled: Compiled, ladder = true) {
  const AGENT = 'tc-super-agent';
  const train = join(root, 'loop-agents', 'train-manager');
  mkdirSync(train, { recursive: true });
  writeFileSync(join(train, 'last-tick.json'), JSON.stringify({ at: now.toISOString(), kpiOk: true, acted: 1 }));
  const organ = elanOrganObserveWith({ mail: () => undefined, organs: () => cachedOrgans, liveness: () => false, railProbe: () => false });
  const runners: Record<string, KindRunner> = {
    'board.read': async () => ({ summary: {}, text: 'stub' }),
    'elan-organ.observe': organ, 'loop-scale-out.dispatch': async () => ({ summary: {}, text: 'stub' }), 'risk-report.respond': async () => ({ summary: {}, text: 'stub' }),
  };
  const deps = organDeps(AGENT, root, seen, ladder);
  console.error('tick start', now.toISOString(), Date.now());
  const result = await runListedTick({ agentId: AGENT, stateRoot: root, home: join(root, 'loop-agents', AGENT), compiled, level: 'live',
    wall: budget('none', {}), startedMs: now.getTime(), nowMs: now.getTime(), now: () => now, runners, supervisor: 'OP', deps: async () => deps });
  console.error('tick end', now.toISOString(), Date.now());
  return result;
}
/** the shipped TC definition with the pre-#48192 contract line (and optionally one more organ nobody built) */
const tcWith = (extra?: string): Compiled => {
  const c = structuredClone(shipped('tc-super-agent'));
  // Recreate the historical bodyless action now that TC ships a dispatch binding.
  if (extra) organsOf(c).organ_contract_breaches = [...(organsOf(c).organ_contract_breaches ?? []), extra];
  return { ...c, actions: c.actions.filter(a => a.id !== 'scale-dispatch') };
};

// ── the resident organ pass on a shipped spec (DSP · RUN-DOCTOR · GUARDIAN run through supervisor/pulse, not the listed walk) ──
const toy = (actions: readonly string[], kpi: () => number | null, kpis: () => ContractKpi[] = () => [], choices: readonly string[] = [],
  facetKpi?: { name: string; value: number | null; target: number; dir: 'at_most' | 'at_least' }): AgentBody => ({
  observe: () => ({ kpi: kpi(), subjects: [], facts: ['toy'], elan: { demand: 0, demandLine: 'toy', choices: choices.map(a => ({ action: a, target: 'x', why: 'toy' })), kpis: kpis(), ...(facetKpi ? { kpi: facetKpi } : {}) } }) as never,
  plan: () => [],
  actions: Object.fromEntries(actions.map(a => [a, { describe: a, run: () => ({ ok: true, line: 'ok' }) }])),
});
const residentOf = (agent: string): { spec: ElanResidentSpec; actions: string[] } => {
  const c = shipped(agent);
  // biome-ignore lint/suspicious/noExplicitAny: the compiled elan block is the resident spec (runListedElan passes it the same way)
  const spec = (c as any).elan as ElanResidentSpec;
  return { spec, actions: [...c.actions.map(a => a.id), ...Object.keys(spec.contract?.graphOrgans ?? {})] };
};
const stagePort = (name: string, value: () => number, target: number) => () => {
  const v = value(); const breached = v < target;
  return { rows: [{ kpi: { name, dir: 'at_least' as const, target, reading: valueReading(v) }, breached }],
    breaches: breached ? [`contract-breach: 계약 위반 — ${name} ${v} (계약 ≥${target})`] : [], line: `단계 계약 ${name} ${v}/${target}` };
};
/** guardian has no goal.yaml card — its card is the DSP card shape with its own address and contract KPI */
const cardOf = (agent: string) => agent === 'guardian' ? { ...loadCard('dsp'), id: 'guardian', address: 'GUARDIAN', kpi: { name: 'elan_contract_defects', dir: 'at_most' as const, target: 0 } } : loadCard(agent);
async function residentTick(agent: string, body: AgentBody, spec: ElanResidentSpec, deps: ElanOrganDeps, state: { acted: Record<string, string>; marks: Record<string, string> }, now: Date) {
  const w = withElanOrgans(body, spec, deps);
  return w.observe({ now, card: cardOf(agent), state, recall: null, level: 'live' } as unknown as Parameters<AgentBody['observe']>[0]);
}

describe('ELAN-BODYLESS-ORGAN-RUNTIME', () => {
  test('TC: the bodyless scale-dispatch is linted once, never shown idle, never missing · a new bodyless organ is linted (RED)', async () => {
    const root = tcWorld(); const seen = fresh();
    for (const m of [0, 35, 40]) await tcTick(root, at(m), seen, tcWith());
    expect(seen.users.length).toBeGreaterThanOrEqual(1);
    for (const u of seen.users) expect(idleSection(u)).not.toContain('scale-dispatch');
    expect(missingNamed(seen, 'scale-dispatch')).toBe(0);
    expect(seen.lints).toEqual([{ key: 'contract-bodyless-organ:tc-super-agent:scale-dispatch', to: 'COS' }]);
    const root2 = tcWorld(); const seen2 = fresh();
    await tcTick(root2, T0, seen2, tcWith('ghost-organ'));
    expect(seen2.lints.map(l => l.key).sort()).toEqual(['contract-bodyless-organ:tc-super-agent:ghost-organ', 'contract-bodyless-organ:tc-super-agent:scale-dispatch']);
  });

  test('TC without a ladder port: the old contract stays — scale-dispatch idle in the prompt · named missing «not built» (review r1)', async () => {
    const root = tcWorld(); const seen = fresh();
    for (const m of [0, 35, 40]) await tcTick(root, at(m), seen, tcWith(), false);
    expect(seen.users.some(u => idleSection(u).includes('scale-dispatch'))).toBe(true);
    expect(ladderRows(root)).toEqual([]);
  });

  test('DSP: a broken stage line (no organ) → one ladder row DSP → GUARDIAN → OP · the contract acts via rx-ladder · 0 unassigned', async () => {
    const root = tmp('dsp'); const seen = fresh(); const { spec, actions } = residentOf('dsp');
    const deps = { ...organDeps('dsp', root, seen), stageContract: stagePort('conductor_feature_queue', () => 11, 15) };
    const state = { acted: {}, marks: {} };
    await residentTick('dsp', toy(actions, () => 0), spec, deps, state, T0);
    await residentTick('dsp', toy(actions, () => 0), spec, deps, state, at(5));
    const rows = ladderRows(root).filter(r => r.kpi === 'conductor_feature_queue');
    expect(rows.length).toBe(1);
    expect([rows[0]!.actor, ...rows[0]!.succession]).toEqual(['DSP', 'GUARDIAN', 'OP', 'DIRECTOR']);
    expect(missingNamed(seen, 'conductor_feature_queue')).toBe(0);
    expect(records(seen).some(r => r.kind === 'action' && r.kpi === 'conductor_feature_queue' && r.organ === 'rx-ladder')).toBe(true);
    expect(seen.lints).toEqual([]);
    // the full succession on the real ledger: due passed → GUARDIAN · due passed again → OP
    await residentTick('dsp', toy(actions, () => 0), spec, deps, state, at(61));
    expect(ladderRows(root).filter(r => r.kpi === 'conductor_feature_queue').map(r => r.actor)).toEqual(['GUARDIAN']);
    await residentTick('dsp', toy(actions, () => 0), spec, deps, state, at(122));
    expect(ladderRows(root).filter(r => r.kpi === 'conductor_feature_queue').map(r => r.actor)).toEqual(['OP']);
  });

  test('DSP: a stage KPI the contract maps to an organ this body runs is that organ\'s — no ladder row (review r1)', async () => {
    const root = tmp('dsp-own'); const seen = fresh(); const { spec, actions } = residentOf('dsp');
    const mapped: ElanResidentSpec = { ...spec, contract: { ...spec.contract!, organs: { ...spec.contract!.organs, conductor_feature_queue: ['assign'] } } };
    const deps = { ...organDeps('dsp', root, seen), stageContract: stagePort('conductor_feature_queue', () => 11, 15) };
    await residentTick('dsp', toy(actions, () => 0), mapped, deps, { acted: {}, marks: {} }, T0);
    expect(ladderRows(root).filter(r => r.kpi === 'conductor_feature_queue')).toEqual([]);
  });

  test('RUN-DOCTOR: no contract · broken stage line → one row · the brain sees the laddered breach · past due it climbs to GUARDIAN', async () => {
    const root = tmp('rd'); const seen = fresh(); const { spec, actions } = residentOf('run-doctor');
    expect(spec.contract ?? null).toBeNull();
    const deps = { ...organDeps('run-doctor', root, seen), stageContract: stagePort('capsules', () => 3, 6) };
    const state = { acted: {}, marks: {} };
    await residentTick('run-doctor', toy(actions, () => 0, () => [], ['retry-other-host']), spec, deps, state, T0);
    expect(ladderRows(root).map(r => [r.kpi, r.actor, r.status])).toEqual([['capsules', 'RUN-DOCTOR', 'open']]);
    expect(seen.users.some(u => u.includes('## 처방 사다리에 오른 위반') && u.includes('capsules → RUN-DOCTOR'))).toBe(true);
    const o = await residentTick('run-doctor', toy(actions, () => 0, () => [], ['retry-other-host']), spec, deps, state, at(61));
    expect(ladderRows(root).map(r => [r.kpi, r.actor, r.status])).toEqual([['capsules', 'GUARDIAN', 'handoff']]);
    expect(o.facts.some(f => f.includes('상향 → GUARDIAN'))).toBe(true);
  });

  test('RUN-DOCTOR: no contract · its KPI has no value → one observation-defect row (review r1)', async () => {
    const root = tmp('rd-blind'); const seen = fresh(); const { spec, actions } = residentOf('run-doctor');
    await residentTick('run-doctor', toy(actions, () => null), spec, organDeps('run-doctor', root, seen), { acted: {}, marks: {} }, T0);
    expect(ladderRows(root).map(r => [r.kpi, r.actor, r.status])).toEqual([[loadCard('run-doctor').kpi.name, 'FED-AUDITOR', 'open']]);
  });

  test('RUN-DOCTOR: the facet KPI reads but the card KPI is null → the card KPI still opens its row (review r1b)', async () => {
    const root = tmp('rd-facet'); const seen = fresh(); const { spec, actions } = residentOf('run-doctor');
    const facet = { name: 'stalled_hands', value: 0, target: 0, dir: 'at_most' as const };
    await residentTick('run-doctor', toy(actions, () => null, () => [], [], facet), spec, organDeps('run-doctor', root, seen), { acted: {}, marks: {} }, T0);
    expect(ladderRows(root).map(r => [r.kpi, r.actor])).toEqual([[loadCard('run-doctor').kpi.name, 'FED-AUDITOR']]);
  });

  test('RUN-DOCTOR: the KPI stays null but the stage line recovers → the stage row verifies on the real value, never climbs (review r1b)', async () => {
    const root = tmp('rd-recover'); const seen = fresh(); const { spec, actions } = residentOf('run-doctor');
    let cap = 3; const facet = { name: 'stalled_hands', value: null as number | null, target: 0, dir: 'at_most' as const };
    const deps = { ...organDeps('run-doctor', root, seen), stageContract: stagePort('capsules', () => cap, 6) };
    const state = { acted: {}, marks: {} };
    await residentTick('run-doctor', toy(actions, () => null, () => [], ['retry-other-host'], facet), spec, deps, state, T0);
    expect(ladderRows(root).filter(r => r.kpi === 'capsules').map(r => r.status)).toEqual(['open']);
    cap = 7;
    await residentTick('run-doctor', toy(actions, () => null, () => [], ['retry-other-host'], facet), spec, deps, state, at(61));
    expect(ladderRows(root).filter(r => r.kpi === 'capsules').map(r => [r.actor, r.status])).toEqual([['RUN-DOCTOR', 'verified']]);
  });

  test('no facet · no contract: a card KPI with no value still opens its row · a value closes it (review r1c)', async () => {
    const root = tmp('plain'); const seen = fresh(); let v: number | null = null;
    const plain: AgentBody = { observe: () => ({ kpi: v, subjects: [], facts: ['plain'] }) as never, plan: () => [], actions: {} };
    const state = { acted: {}, marks: {} };
    await residentTick('run-doctor', plain, { selfCheck: { afterMin: 10 }, brain: null }, organDeps('run-doctor', root, seen), state, T0);
    expect(ladderRows(root).map(r => [r.actor, r.status])).toEqual([['FED-AUDITOR', 'open']]);
    v = 0.9;
    await residentTick('run-doctor', plain, { selfCheck: { afterMin: 10 }, brain: null }, organDeps('run-doctor', root, seen), state, at(1));
    expect(ladderRows(root).map(r => r.status)).toEqual(['verified']);
  });

  test('a stage row opened with a facet · the facet gone and the stage recovered → the no-facet pass verifies it on the stage value (review r1d)', async () => {
    const root = tmp('nofacet'); const seen = fresh(); const { spec, actions } = residentOf('run-doctor');
    let cap = 3; const deps = { ...organDeps('run-doctor', root, seen), stageContract: stagePort('capsules', () => cap, 6) };
    const state = { acted: {}, marks: {} };
    await residentTick('run-doctor', toy(actions, () => 0.9, () => [], ['retry-other-host']), spec, deps, state, T0);
    expect(ladderRows(root).filter(r => r.kpi === 'capsules').map(r => r.status)).toEqual(['open']);
    cap = 7;
    const plain: AgentBody = { observe: () => ({ kpi: 0.9, subjects: [], facts: ['plain'] }) as never, plan: () => [], actions: {} };
    await residentTick('run-doctor', plain, spec, deps, state, at(61));
    expect(ladderRows(root).filter(r => r.kpi === 'capsules').map(r => [r.actor, r.status])).toEqual([['RUN-DOCTOR', 'verified']]);
  });

  test('the card KPI null while a stage line of the same name reads → the blind row stays open (never verified on the other source) (review r1e)', async () => {
    const root = tmp('same-name'); const seen = fresh(); const { spec, actions } = residentOf('run-doctor');
    const name = loadCard('run-doctor').kpi.name;
    const deps = { ...organDeps('run-doctor', root, seen), stageContract: stagePort(name, () => 9, 1) };
    const state = { acted: {}, marks: {} };
    for (const m of [0, 1]) await residentTick('run-doctor', toy(actions, () => null, () => [], ['retry-other-host']), spec, deps, state, at(m));
    expect(ladderRows(root).filter(r => r.id.includes(':blind:')).map(r => [r.kpi, r.status])).toEqual([[name, 'open']]);
  });

  test('contractless KPIs by source: the stage line wins the sweep read · a name blind in ANY source is blind (review r1c–r1d)', () => {
    const stage = { rows: [{ kpi: { name: 'capsules', dir: 'at_least' as const, target: 6, reading: valueReading(7) }, breached: false }], breaches: [], line: '' };
    for (const facetValue of [null, 5]) {
      const list = contractlessKpis({ kpi: { name: 'card', dir: 'at_least', target: 1 } }, { kpi: null, subjects: [], facts: [] } as never,
        { demand: 0, demandLine: '', choices: [], kpi: { name: 'capsules', value: facetValue, target: 6, dir: 'at_least' } } as never, stage);
      expect(sweepRead(list)('capsules')).toBe(7);
    }
    const same = contractlessKpis({ kpi: { name: 'capsules', dir: 'at_least', target: 6 } }, { kpi: null, subjects: [], facts: [] } as never, undefined, stage);
    expect(blindEntries(same, k => k.reading === null).map(e => [e.k.name, e.blind, e.value])).toEqual([['capsules', true, 7]]);
  });

  test('GUARDIAN: pre-#48214 breached KPI declared [] → one row GUARDIAN → OP · every organ has a body (no lint) · 0 unassigned', async () => {
    const root = tmp('gd'); const seen = fresh(); const { spec, actions } = residentOf('guardian');
    // #48214 gave this KPI a body. Recreate the organless regression explicitly, as tcWith does above.
    expect(spec.contract?.organs.host_load_per_cpu).toContain('host-load-relief');
    const organless: ElanResidentSpec = { ...spec, contract: { ...spec.contract!,
      organs: { ...spec.contract!.organs, host_load_per_cpu: [] } } };
    const load = (): ContractKpi[] => [{ name: 'host_load_per_cpu', dir: 'at_most', target: 1.5, reading: valueReading(2.21) }];
    await residentTick('guardian', toy(actions, () => 0, load), organless, organDeps('guardian', root, seen), { acted: {}, marks: {} }, T0);
    const rows = ladderRows(root).filter(r => r.kpi === 'host_load_per_cpu');
    expect(rows.map(r => [r.actor, r.succession[0]])).toEqual([['GUARDIAN', 'OP']]);
    expect(missingNamed(seen, 'host_load_per_cpu')).toBe(0);
    expect(seen.lints).toEqual([]);
  });

  test('BLIND: a KPI with no value 3 ticks → one observation-defect row (ownerless → FED-AUDITOR) · tick 3 climbs · a value → verified', async () => {
    const root = tmp('blind'); const seen = fresh(); const { spec, actions } = residentOf('dsp');
    const state = { acted: {}, marks: {} }; let v: number | null = null;
    const deps = organDeps('dsp', root, seen);
    const kpi = loadCard('dsp').kpi.name;
    for (const m of [0, 1]) await residentTick('dsp', toy(actions, () => v), spec, deps, state, at(m));
    expect(ladderRows(root).filter(r => r.kpi === kpi).map(r => [r.actor, r.status, r.verify])).toEqual([['FED-AUDITOR', 'open', `${kpi} measured`]]);
    const o3 = await residentTick('dsp', toy(actions, () => v), spec, deps, state, at(2));
    expect(ladderRows(root).filter(r => r.kpi === kpi).map(r => [r.actor, r.status])).toEqual([['GUARDIAN', 'handoff']]);
    expect(o3.facts.some(f => f.startsWith(`관측 결함 상향 — ${kpi} → GUARDIAN`))).toBe(true);
    v = 0;
    await residentTick('dsp', toy(actions, () => v), spec, deps, state, at(3));
    expect(ladderRows(root).filter(r => r.kpi === kpi).map(r => r.status)).toEqual(['verified']);
  });

  test('BRD: pickable_per_idle unknown → the reason line ⊕ one observation-defect row · a snapshot closes it', async () => {
    const root = tmp('brd');
    const deps: RightsTurnDeps = {
      spec: () => rightsTurnSpecOf('brd'), table: ref => loadRights(ref), measure: () => 60, tabLive: () => false,
      boards: () => ({ current: '0.4.20', next: '0.4.21', later: [] }), readyOn: () => [], situation: () => '', context: () => null, llm: () => null,
      ports: { eln: () => ({ ok: true, out: '' }), record: () => 'case:1', receipt: () => true, mail: () => 1 }, post: () => 1, ladder: liveLadder(root),
    };
    const card = loadCard('brd');
    const body = createRightsTurnBody({ stateRoot: root, card }, deps);
    const o = await body.observe({ now: T0, card } as unknown as Parameters<AgentBody['observe']>[0]);
    expect(o.facts.some(f => f.startsWith('pickable_per_idle 모름 — fleet-conductor candidates.json unreadable'))).toBe(true);
    expect(ladderRows(root).map(r => [r.kpi, r.actor, r.status])).toEqual([['pickable_per_idle', 'FED-AUDITOR', 'open']]);
    // blind 3 turns in a row → the row climbs one rung (FED-AUDITOR → GUARDIAN)
    for (const m of [1, 2]) await createRightsTurnBody({ stateRoot: root, card }, deps).observe({ now: at(m / 10), card } as unknown as Parameters<AgentBody['observe']>[0]);
    expect(ladderRows(root).map(r => [r.actor, r.status])).toEqual([['GUARDIAN', 'handoff']]);
    const dir = join(root, 'loop-agents', 'fleet-conductor'); mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'candidates.json'), JSON.stringify({ at: at(-100).toISOString(), eligible: { '0.4.20': 3 }, capacity: { freeHosts: 1 }, 'needs-contract': [] }));
    expect(supplySnapshotWhy(root, deps, rightsTurnSpecOf('brd').pull!, at(2), 30).why).toContain('older than 30m');
    writeFileSync(join(dir, 'candidates.json'), JSON.stringify({ at: at(1).toISOString(), eligible: { '0.4.20': 3 }, capacity: {}, 'needs-contract': [] }));
    expect(supplySnapshotWhy(root, deps, rightsTurnSpecOf('brd').pull!, at(2), 30).why).toBe('fleet-conductor candidates.json capacity.freeHosts missing');
    writeFileSync(join(dir, 'candidates.json'), JSON.stringify({ at: at(1).toISOString(), eligible: { '0.4.19': 3 }, capacity: { freeHosts: 1 }, 'needs-contract': [] }));
    expect(supplySnapshotWhy(root, deps, rightsTurnSpecOf('brd').pull!, at(2), 30).why).toBe('fleet-conductor candidates.json eligible[0.4.20] missing (board 0.4.20 not in the conductor\'s boards)');
    writeFileSync(join(dir, 'candidates.json'), JSON.stringify({ at: at(1).toISOString(), eligible: { '0.4.20': 3 }, capacity: { freeHosts: 1, room: 1 }, 'needs-contract': [] }));
    expect(supplySnapshotWhy(root, deps, rightsTurnSpecOf('brd').pull!, at(2), 30).why).toBe('idle hands snapshot or fleet capacity unread or stale');
    await createRightsTurnBody({ stateRoot: root, card }, deps).observe({ now: at(2), card } as unknown as Parameters<AgentBody['observe']>[0]);
    expect(ladderRows(root).map(r => r.status)).toEqual(['handoff']);
    mkdirSync(join(root, 'idle-hands'), { recursive: true });
    writeFileSync(join(root, 'idle-hands', 'last.json'), JSON.stringify({ at: at(1).toISOString(), measures: { idleHands: 1 } }));
    await createRightsTurnBody({ stateRoot: root, card }, deps).observe({ now: at(2), card } as unknown as Parameters<AgentBody['observe']>[0]);
    expect(ladderRows(root).map(r => r.status)).toEqual(['verified']);
  });

  test('REPAIR-OFF: unrouted TC organs name scale-dispatch missing · DSP without the ladder port names conductor_feature_queue:unassigned (RED)', async () => {
    const old = organsOf(tcWith());
    const kpis: ContractKpi[] = [{ name: 'capsule_reassignments', dir: 'at_most', target: 0, reading: valueReading(3) }];
    const input = { kpis, acts: [], available: new Set(['prescribe-front-red']), declined: {}, brainMissing: [], excluded: {} };
    const off = evaluateContract({ organs: old }, input);
    expect(off.records.some(r => r.kind === 'missing-organ' && r.organ === 'scale-dispatch')).toBe(true);
    const on = evaluateContract({ organs: routeBodyless(old, new Set(['scale-dispatch'])).organs }, { ...input, available: new Set(['prescribe-front-red', 'rx-ladder']), acts: [{ action: 'rx-ladder', target: 'row', via: 'acted' as const }] });
    expect(on.records.some(r => r.kind === 'missing-organ')).toBe(false);
    const root = tmp('off'); const seen = fresh(); const { spec, actions } = residentOf('dsp');
    const deps = { ...organDeps('dsp', root, seen, false), stageContract: stagePort('conductor_feature_queue', () => 11, 15) };
    await residentTick('dsp', toy(actions, () => 0), spec, deps, { acted: {}, marks: {} }, T0);
    expect(missingNamed(seen, 'conductor_feature_queue:unassigned')).toBe(1);
    expect(ladderRows(root)).toEqual([]);
  });
});
