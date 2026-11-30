// SIM-WORLD supervisors · HAND-TAB-NORMALIZE ⊕ TA-LAND-NORMALIZE (대표 11-30 05:2x «손탭 정상화, TA 정상화 둘 다 누가 책임소재를 쥐고
// 있는지 명확하게 어싸인하고 액션이 없지 않도록 바로 조치» · D-20261129-04 감독 구조 변경 = 시뮬 필수). Every scene drives the REAL
// shipped graph bodies (graphs/triggers/hand-tab-health.yaml · ta-land-rate.yaml through readGraphBody ⊕ GRAPH_BODY_TICK), the real
// shared kinds (tab-health-kind · ta-land-kind ⊕ kit/tab-health · kit/ta-land), the real kit/case-ledger on a temp state root and
// kit/supervisor-index/owners over the shipped tree — only the doors (rows · restart · wake · incident · finish · refire · cell)
// are ports. Expectations are independent literals (rule 11).
//   TAB-OLD-BUILD   — an idle hand on an old build → ONE same-session restart → once alive, ONE «eln work next» wake → the case
//                     closes · a WORKING hand on the same old build is never touched · a healthy hand opens no case.
//   TAB-QUEUE-STUCK — four hands with a stuck input queue that never heals → ≤ 3 restarts per tick · each hand restarted exactly
//                     twice (fewest-first: none starved) → ONE incident each (owner GUARDIAN) → no third restart · KPI = 4 once
//                     the episodes pass 15 min.
//   TA-LAND-REPEAT  — TA land rate 3/10 → KPI 0.3 breach · each death class prescribed once (its existing graph refired) ·
//                     land:pregate-red 3× → ONE upstream cell TA-LAND-LAND-PREGATE-RED owned by TC · a class the autopsy already
//                     carded gets no second cell · research runs excluded · the next tick repeats nothing · classes leaving the
//                     window close their cases.
//   TAB-TA-OWNERS   — `eln loop owners`: hand_tab_healthy → hand-steward · ta_land_rate → run-doctor · 0 unowned KPIs · 0 watch-only
//                     detectors · both kinds registered · detect→act over the scene's cases = 100%.
import { mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { tickAgent, type AgentPorts, type TickReport } from '../../../loop-agent/runtime.js';
import { GRAPH_BODY_TICK, readGraphBody } from '../../../loop-agent/v3/graph-body.js';
import { loadBodyForKind } from '../../../loop-agent/registry.js';
import { createTabHealthBody, TAB_CASE_DOMAIN, type TabHealthDeps } from '../../../loop-agent/v3/tab-health-kind.js';
import { createTaLandBody, TA_CASE_DOMAIN, type TaLandDeps } from '../../../loop-agent/v3/ta-land-kind.js';
import { parseTaLandPack, type DeathRow } from '../../../kit/ta-land/index.js';
import type { TabRow } from '../../../kit/tab-health/index.js';
import { readCases } from '../../../kit/case-ledger/index.js';
import { accountability, detectActRatio } from '../../../kit/supervisor-index/owners.js';
import { parse } from 'yaml';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const MIN = 60_000; // not-policy: unit conversion (the scenario clock unit)
const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });
const iso = (ms: number) => new Date(ms).toISOString();
const seeds = (s: number) => [s, s + 1, s + 2, s + 3, s + 4];

/** One hand row as the fed snapshot gives it (healthy idle hand by default). */
function hand(seat: string, at: number, o: Partial<TabRow> = {}): TabRow {
  return { seat, role: 'hand', pane: 'IDLE', since: iso(at - 2 * MIN), build: { age: 'current' }, stalled: false, queue: 0,
    lastTurn: { at: iso(at - 2 * MIN), outcome: 'did' }, mail: { unacked: 0, oldestAgeMin: null }, hand: { state: 'idle', cell: null }, session: `sess-${seat.toLowerCase()}`, ...o };
}

function ports(state: string, id: string, l0: string, posts: string[]): AgentPorts {
  return { memory: fileAgentMemory(state, id, l0), post: (k, to) => { posts.push(`${to}:${k}`); return posts.length; }, beat: () => {} };
}

interface TabWorld { rows: (now: Date) => TabRow[]; restarts: string[]; wakes: string[]; incidents: string[] }
function tabBody(state: string, w: TabWorld) {
  const gb = readGraphBody('hand-tab-health');
  const deps: TabHealthDeps = {
    rows: now => w.rows(now),
    restart: seat => { w.restarts.push(seat); return { ok: true, line: 'seat-control migrate 수락' }; },
    wake: seat => { w.wakes.push(seat); return { ok: true, line: 'work next 깨움 mail #1' }; },
    incident: seat => { w.incidents.push(`GUARDIAN:hand-tab:${seat}`); return { ok: true, line: '사건 opened (GUARDIAN · OP)', ref: `incident:hand-tab:${seat}` }; },
  };
  const body = createTabHealthBody({ stateRoot: state, card: gb.card }, deps);
  const posts: string[] = [];
  const p = ports(state, gb.card.id, gb.card.supervisor, posts);
  return { gb, posts, tick: (at: number): Promise<TickReport> => tickAgent(gb.card, body, p, new Date(at), { graph: GRAPH_BODY_TICK, ...(gb.card.policies ? { policies: gb.card.policies } : {}) }) };
}
const ladder = (state: string, domain: string, id: string) => readCases(state, domain).find(c => c.id === id)?.history.filter(h => !h.note).map(h => h.state).join('>') ?? 'none';

interface TaWorld { deaths: DeathRow[]; refires: string[]; cells: string[]; finish: { launched: number; landed: number; landingRate: number } }
function taBody(state: string, w: TaWorld) {
  const gb = readGraphBody('ta-land-rate');
  const pack = parseTaLandPack(parse(readFileSync(join(REPO, 'graphs', 'policies', 'ta-land.yaml'), 'utf8')));
  const deps: TaLandDeps = {
    pack: () => pack, finish: () => w.finish, deaths: () => w.deaths,
    existingCell: cls => (cls === 'land:stale-head' ? 'AUTOPSY-LAND-STALE-HEAD' : null), cellsToday: () => 0,
    refire: trigger => { w.refires.push(trigger); return { ok: true, line: `레지스트리에 ${trigger} 실행 요청` }; },
    openCell: (cellId, owner) => { w.cells.push(`${cellId}:${owner}`); return { ok: true, line: `칸 ${cellId} 추가 (주인 ${owner})` }; },
  };
  const body = createTaLandBody({ stateRoot: state, card: gb.card }, deps);
  const posts: string[] = [];
  const p = ports(state, gb.card.id, gb.card.supervisor, posts);
  return { gb, posts, tick: (at: number): Promise<TickReport> => tickAgent(gb.card, body, p, new Date(at), { graph: GRAPH_BODY_TICK, ...(gb.card.policies ? { policies: gb.card.policies } : {}) }) };
}

export const simWorldScenarios: SimWorldScenario[] = [
  {
    id: 'TAB-OLD-BUILD',
    title: 'old-build idle hand → one same-session restart → one eln work next wake → case closed · working hand on the same old build untouched · healthy hand no case',
    async run(ctx) {
      for (const seed of seeds(ctx.seed)) {
        const state = join(ctx.universeRoot, `old-${seed}`); mkdirSync(state, { recursive: true });
        const sick = `HAND-${String(seed).padStart(2, '0')}`; const busy = `HAND-${String(seed + 20)}`; const fine = `HAND-${String(seed + 40)}`;
        const T = Date.parse('2026-11-30T05:30:00Z') + seed * MIN;
        let restarted = false;
        const w: TabWorld = { restarts: [], wakes: [], incidents: [], rows: now => [
          hand(sick, now.getTime(), { build: { age: restarted ? 'current' : 'older' } }),
          hand(busy, now.getTime(), { pane: 'WORKING', build: { age: 'older' }, lastTurn: { at: iso(now.getTime()), outcome: 'running' } }),
          hand(fine, now.getTime()),
        ] };
        const b = tabBody(state, w);
        const r1 = await b.tick(T); restarted = w.restarts.includes(sick);
        const r2 = await b.tick(T + 6 * MIN);
        const r3 = await b.tick(T + 12 * MIN);
        const r4 = await b.tick(T + 18 * MIN);
        const cases = readCases(state, TAB_CASE_DOMAIN).map(c => c.id);
        ctx.recorder.event('sup:tab-old-build', { seed, sick, restarts: w.restarts, wakes: w.wakes, incidents: w.incidents, cases, ladder: ladder(state, TAB_CASE_DOMAIN, `tab:${sick}`), acted: [r1.acted, r2.acted, r3.acted, r4.acted], kpi: [r1.kpi, r2.kpi, r3.kpi, r4.kpi] });
        if (JSON.stringify(w.restarts) !== JSON.stringify([sick])) return fail('one-restart', `seed ${seed}: ${JSON.stringify(w.restarts)}`);
        if (JSON.stringify(w.wakes) !== JSON.stringify([sick])) return fail('one-work-next', `seed ${seed}: ${JSON.stringify(w.wakes)}`);
        if (w.incidents.length) return fail('no-incident', `seed ${seed}: ${JSON.stringify(w.incidents)}`);
        if (JSON.stringify(cases) !== JSON.stringify([`tab:${sick}`])) return fail('one-case', `seed ${seed}: ${JSON.stringify(cases)}`);
        if (ladder(state, TAB_CASE_DOMAIN, `tab:${sick}`) !== 'detected>acting>resolved') return fail('ladder', `seed ${seed}: ${ladder(state, TAB_CASE_DOMAIN, `tab:${sick}`)}`);
        if (r4.acted.length || r4.kpi !== 0) return fail('quiet-after', `seed ${seed}: ${JSON.stringify(r4.acted)} kpi ${r4.kpi}`);
        if (r1.kpi !== 0) return fail('kpi-not-sustained-yet', `seed ${seed}: ${r1.kpi}`);
      }
      return { ok: true };
    },
  },
  {
    id: 'TAB-QUEUE-STUCK',
    title: 'four stuck-queue hands that never heal → ≤3 restarts per tick · each restarted exactly twice · one incident each (GUARDIAN) · no third restart · KPI 4 after 15 min',
    async run(ctx) {
      for (const seed of seeds(ctx.seed)) {
        const state = join(ctx.universeRoot, `queue-${seed}`); mkdirSync(state, { recursive: true });
        const seats = [1, 2, 3, 4].map(i => `HAND-${String(seed * 10 + i)}`);
        const T = Date.parse('2026-11-30T05:40:00Z') + seed * MIN;
        const w: TabWorld = { restarts: [], wakes: [], incidents: [], rows: now => seats.map(s => hand(s, now.getTime(), { queue: 2, since: iso(now.getTime() - 10 * MIN) })) };
        const b = tabBody(state, w);
        const per: number[] = []; const kpis: Array<number | null> = [];
        for (const k of [0, 6, 12, 18, 24]) { const before = w.restarts.length; const r = await b.tick(T + k * MIN); per.push(w.restarts.length - before); kpis.push(r.kpi); }
        const counts = seats.map(s => w.restarts.filter(x => x === s).length);
        ctx.recorder.event('sup:tab-queue-stuck', { seed, per, counts, incidents: w.incidents, kpis, ladders: seats.map(s => ladder(state, TAB_CASE_DOMAIN, `tab:${s}`)) });
        if (Math.max(...per) > 3) return fail('cap-3', `seed ${seed}: ${JSON.stringify(per)}`);
        if (JSON.stringify(per) !== '[3,3,2,0,0]') return fail('per-tick', `seed ${seed}: ${JSON.stringify(per)}`);
        if (JSON.stringify(counts) !== '[2,2,2,2]') return fail('twice-each', `seed ${seed}: ${JSON.stringify(counts)}`);
        if (JSON.stringify([...w.incidents].sort()) !== JSON.stringify(seats.map(s => `GUARDIAN:hand-tab:${s}`).sort())) return fail('one-incident-each', `seed ${seed}: ${JSON.stringify(w.incidents)}`);
        if (w.wakes.length) return fail('no-wake-when-sick', `seed ${seed}: ${JSON.stringify(w.wakes)}`);
        if (seats.some(s => ladder(state, TAB_CASE_DOMAIN, `tab:${s}`) !== 'detected>acting>acting>escalated')) return fail('ladder', `seed ${seed}: ${JSON.stringify(seats.map(s => ladder(state, TAB_CASE_DOMAIN, `tab:${s}`)))}`);
        if (kpis[0] !== 0 || kpis[3] !== 4) return fail('kpi-sustained', `seed ${seed}: ${JSON.stringify(kpis)}`);
      }
      return { ok: true };
    },
  },
  {
    id: 'TA-LAND-REPEAT',
    title: 'TA land rate 0.3 breach · each class prescribed once by its existing graph · land:pregate-red 3× → one TC upstream cell · autopsy-carded class no second cell · research excluded · second tick repeats nothing · classes leaving the window close',
    async run(ctx) {
      for (const seed of seeds(ctx.seed)) {
        const state = join(ctx.universeRoot, `ta-${seed}`); mkdirSync(state, { recursive: true });
        const T = Date.parse('2026-11-30T06:00:00Z') + seed * MIN;
        const d = (n: number, cls: string, kind: string, ago: number): DeathRow => ({ id: `${kind}:${seed}:${n}`, at: iso(T - ago * MIN), kind, ref: `pr:${40900 + seed * 10 + n}`, cls });
        const w: TaWorld = { refires: [], cells: [], finish: { launched: 10, landed: 3, landingRate: 0.3 }, deaths: [
          d(1, 'land:pregate-red', 'land-refused', 300), d(2, 'land:pregate-red', 'land-refused', 200), d(3, 'land:pregate-red', 'land-refused', 100),
          d(4, 'run:self-implement:stall', 'run-died', 50),
          ...[5, 6, 7, 8].map(n => d(n, 'land:stale-head', 'land-refused', 40 + n)),
          ...[9, 10, 11, 12, 13].map(n => d(n, 'run:natural-language-research:question-plan:aborted', 'run-died', 30)),
        ] };
        const b = taBody(state, w);
        const r1 = await b.tick(T);
        const r2 = await b.tick(T + 61 * MIN);
        const r3 = await b.tick(T + 25 * 60 * MIN);   // every death is now outside the 24 h window
        const cases = readCases(state, TA_CASE_DOMAIN).map(c => `${c.id}:${c.state}`).sort();
        ctx.recorder.event('sup:ta-land-repeat', { seed, kpi: r1.kpi, kpiOk: r1.kpiOk, refires: w.refires, cells: w.cells, acted2: r2.acted, cases });
        if (r1.kpi !== 0.3 || r1.kpiOk !== false) return fail('kpi-breach', `seed ${seed}: ${r1.kpi} ${String(r1.kpiOk)}`);
        if (JSON.stringify([...w.refires].sort()) !== JSON.stringify(['run-doctor-agent', 'run-supervisor-agent', 'train-manager-agent'])) return fail('prescribe-once', `seed ${seed}: ${JSON.stringify(w.refires)}`);
        if (JSON.stringify(w.cells) !== JSON.stringify(['TA-LAND-LAND-PREGATE-RED:TC'])) return fail('one-upstream-cell', `seed ${seed}: ${JSON.stringify(w.cells)}`);
        if (r2.acted.length) return fail('no-repeat', `seed ${seed}: ${JSON.stringify(r2.acted)}`);
        if (JSON.stringify(cases) !== JSON.stringify(['cls:land:pregate-red:resolved', 'cls:land:stale-head:resolved', 'cls:run:self-implement:stall:resolved'])) return fail('settle', `seed ${seed}: ${JSON.stringify(cases)}`);
        if (r3.kpi !== 0.3) return fail('kpi-still-read', `seed ${seed}: ${r3.kpi}`);
      }
      return { ok: true };
    },
  },
  {
    id: 'TAB-TA-OWNERS',
    title: 'eln loop owners: hand_tab_healthy → hand-steward · ta_land_rate → run-doctor · 0 unowned KPIs · 0 watch-only detectors · both kinds registered · detect→act 100%',
    async run(ctx) {
      for (const seed of seeds(ctx.seed)) {
        const a = accountability(REPO);
        const row = (k: string) => a.kpis.find(x => x.kpi === k);
        const det = (g: string) => a.detectors.find(x => x.graph === g);
        const state = join(ctx.universeRoot, `own-${seed}`); mkdirSync(state, { recursive: true });
        const T = Date.parse('2026-11-30T06:30:00Z') + seed * MIN;
        const tab = tabBody(state, { restarts: [], wakes: [], incidents: [], rows: now => [hand(`HAND-${seed}`, now.getTime(), { pane: 'EXITED' })] });
        await tab.tick(T);
        const ta = taBody(state, { refires: [], cells: [], finish: { launched: 4, landed: 2, landingRate: 0.5 }, deaths: [{ id: `land:${seed}`, at: iso(T - 10 * MIN), kind: 'land-refused', ref: 'pr:1', cls: 'land:tsc' }] });
        await ta.tick(T);
        const ratio = detectActRatio(state, new Date(T + MIN), 24);
        let kinds = 0;
        for (const [kind, g] of [['tab-health.observe', 'hand-tab-health'], ['ta-land.observe', 'ta-land-rate']] as const) {
          try { await loadBodyForKind(kind, { stateRoot: state, card: readGraphBody(g).card }); kinds += 1; } catch { /* counted below */ }
        }
        ctx.recorder.event('sup:tab-ta-owners', { seed, tab: row('hand_tab_healthy'), ta: row('ta_land_rate'), dTab: det('hand-tab-health'), dTa: det('ta-land-rate'), unownedKpis: a.unownedKpis, unownedDetectors: a.unownedDetectors, ratio, kinds });
        if (JSON.stringify(row('hand_tab_healthy')?.owners) !== '["hand-steward"]') return fail('tab-owner', JSON.stringify(row('hand_tab_healthy')));
        if (JSON.stringify(row('ta_land_rate')?.owners) !== '["run-doctor"]') return fail('ta-owner', JSON.stringify(row('ta_land_rate')));
        if (det('hand-tab-health')?.owner !== 'hand-steward' || det('hand-tab-health')?.ok !== true) return fail('tab-detector', JSON.stringify(det('hand-tab-health')));
        if (det('ta-land-rate')?.owner !== 'run-doctor' || det('ta-land-rate')?.ok !== true) return fail('ta-detector', JSON.stringify(det('ta-land-rate')));
        if (a.unownedKpis.length || a.unownedDetectors.length || a.duplicateOwnerKpis.length) return fail('watch-only-0', JSON.stringify({ k: a.unownedKpis, d: a.unownedDetectors, dup: a.duplicateOwnerKpis }));
        if (kinds !== 2) return fail('kinds-registered', `seed ${seed}: ${kinds}`);
        if (!ratio || ratio.detected !== 2 || ratio.acted !== 2) return fail('detect-act', `seed ${seed}: ${JSON.stringify(ratio)}`);
      }
      return { ok: true };
    },
  },
];
