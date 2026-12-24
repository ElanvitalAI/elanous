// SIM-WORLD supervisors · MAIN-RED-LIAISON-BRD-KPI-ORPHAN (0.4.23 P0 · fix #48625 @417b1a452f) — BRD's supply KPI is on the KPI tree.
// Fix: graphs/policies/liaison-map.yaml ties BRD's supply KPIs to the KPI tree through the 공급 domain (rnr.domains.공급.kpis) —
// pickable_per_idle (#48625 · also the 공급-집을 수 있음 stage row) and the roster-depth four (#49191 declared them on BRD only) — so the liaison lint
// (the `eln federation lint` composition: parseLiaisonMap over the map text → lintLiaisonMap with the shipped loop-agent facts) has no
// kpi-orphan for BRD. Synthetic events: the shipped map text is written into ctx.universeRoot and fed to the REAL parser ⊕ lint; the
// disabling mutation (both links removed from that copy) must bring the orphan back. No shadow mode — the shipped file is the input.
//   C1  shipped map → no kpi-orphan finding for BRD · BRD's supply KPIs keep their directions · 공급 domain carries them with A = BRD
//   E1  the same map with those KPIs removed from the 공급 domain and the pickable stage row → exactly the literal BRD kpi-orphan line
//   U1  both inputs go through the real entry point from a file in the universe root (no in-memory shortcut)
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { LIAISON_MAP_PATH, lintLiaisonMap, parseLiaisonMap, readLoopAgentFacts } from '../../../kit/liaison/index.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const FIXED_LINE = 'kpis: [ready_to_claim_per_hour, pickable_per_idle, cells_without_evidence_cmd_ratio, placeable_roster_depth, roster_total, time_below_floor_min, basics_per_feature]';
const DISABLED_LINE = 'kpis: [ready_to_claim_per_hour, cells_without_evidence_cmd_ratio]';
const SUPPLY_KPIS = ['pickable_per_idle', 'placeable_roster_depth', 'roster_total', 'time_below_floor_min', 'basics_per_feature'];
const STAGE_ROW = /^ *- \{ stage: [^,]+, owner: BRD, kpi: pickable_per_idle,.*\n/mu;

/** The real entry point over one map file: parse → lint (shipped loop agents) → BRD kpi-orphan lines ⊕ the BRD/supply facts. */
function lintFile(path: string) {
  const { map, errors } = parseLiaisonMap(readFileSync(path, 'utf8'), path);
  if (!map) return { parsed: false, errors, allOrphans: [] as string[], brdOrphans: [] as string[], brdDir: [] as string[], supplyKpi: [] as string[], supplyA: [] as string[] };
  const findings = lintLiaisonMap({ map, loopAgents: readLoopAgentFacts(), targetKeys: [], orgSeats: [], deadOrForwarded: new Map() });
  const supply = map.rnr.domains.get('공급');
  return {
    parsed: true, errors,
    allOrphans: findings.filter(f => f.code === 'kpi-orphan').map(f => f.message),
    brdOrphans: findings.filter(f => f.code === 'kpi-orphan' && f.message.startsWith('BRD:')).map(f => f.message),
    brdDir: SUPPLY_KPIS.map(k => `${k}:${map.actors.get('BRD')?.kpis?.[k] ?? 'none'}`),
    supplyKpi: SUPPLY_KPIS.filter(k => supply?.kpis.includes(k)),
    supplyA: [...(supply?.A ?? [])],
  };
}

export function runBrdKpiOrphan(ctx: Pick<SimWorldScenarioContext, 'universeRoot'>) {
  const dir = join(ctx.universeRoot, 'graphs', 'policies'); mkdirSync(dir, { recursive: true });
  // the map imports its liaison-*.yaml siblings (stage_imports · board_import) — the universe gets the whole shipped set
  const src = dirname(LIAISON_MAP_PATH);
  for (const f of readdirSync(src).filter(f => /^liaison-.*\.yaml$/u.test(f))) writeFileSync(join(dir, f), readFileSync(join(src, f), 'utf8'));
  const shipped = readFileSync(LIAISON_MAP_PATH, 'utf8');
  const fixedPath = join(dir, 'liaison-map.yaml');
  const disabledText = shipped.replace(FIXED_LINE, DISABLED_LINE).replace(STAGE_ROW, '');
  const disabledPath = join(dir, 'liaison-map.disabled.yaml');
  writeFileSync(disabledPath, disabledText);
  const fixed = lintFile(fixedPath);
  const disabled = lintFile(disabledPath);
  return {
    c1: { parsed: fixed.parsed, brdOrphans: fixed.brdOrphans, brdDir: fixed.brdDir, supplyKpi: fixed.supplyKpi, supplyA: fixed.supplyA },
    e1: { mutated: shipped.includes(FIXED_LINE) && STAGE_ROW.test(shipped), parsed: disabled.parsed, brdOrphans: disabled.brdOrphans, supplyKpi: disabled.supplyKpi },
    e1AllOrphans: fixed.allOrphans,
    // U1 also drives the shipped map path directly, rather than the copied map.
    u1Shipped: lintFile(LIAISON_MAP_PATH),
  };
}

const EXPECTED = {
  c1: { parsed: true, brdOrphans: [] as string[],
    brdDir: ['pickable_per_idle:at_least', 'placeable_roster_depth:at_least', 'roster_total:at_least', 'time_below_floor_min:at_most', 'basics_per_feature:at_least'],
    supplyKpi: ['pickable_per_idle', 'placeable_roster_depth', 'roster_total', 'time_below_floor_min', 'basics_per_feature'], supplyA: ['BRD'] },
  e1: { mutated: true, parsed: true,
    brdOrphans: ['BRD: 5 KPI not on the KPI tree (not tied to lands_per_hour) — placeable_roster_depth, roster_total, time_below_floor_min, basics_per_feature, pickable_per_idle'],
    supplyKpi: [] as string[] },
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MAIN-RED-LIAISON-BRD-KPI-ORPHAN',
  title: "BRD's supply KPIs (pickable_per_idle and roster depth) are tied to the KPI tree through the supply domain (no kpi-orphan); removing the links orphans them",
  async run(ctx): Promise<SimWorldScenarioOutcome> {
    const got = runBrdKpiOrphan(ctx);
    ctx.recorder.event('liaison-lint', { engine: ctx.engine, ...got });
    for (const key of ['c1', 'e1'] as const) {
      if (JSON.stringify(got[key]) !== JSON.stringify(EXPECTED[key])) return { ok: false, reason: `${key.toUpperCase()} BRD KPI check`, diff: `${key.toUpperCase()} BRD KPI check expected ${JSON.stringify(EXPECTED[key])} but observed ${JSON.stringify(got[key])}` };
    }
    // The full all-supervisor assertion is a product gap (GATE-DESK); do not hide it by treating it as an expected orphan.
    const e1Dsp = got.e1AllOrphans.filter(message => message.startsWith('DSP:'));
    if (e1Dsp.length) return { ok: false, diff: `E1 DSP KPI orphans expected [] but observed ${JSON.stringify(e1Dsp)}` };
    const u1Dsp = got.u1Shipped.allOrphans.filter(message => message.startsWith('DSP:'));
    if (!got.u1Shipped.parsed || u1Dsp.length) return { ok: false, diff: `U1 shipped map expected parsed=true and DSP KPI orphans=[] but observed parsed=${got.u1Shipped.parsed} and DSP KPI orphans=${JSON.stringify(u1Dsp)} errors=${JSON.stringify(got.u1Shipped.errors)}` };
    return { ok: true };
  },
}];
