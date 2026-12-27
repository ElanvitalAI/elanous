// SIM-WORLD supervisors · RNR-MAP-ONE-SOURCE (대표 11-30 21:2x «R&R 지도를 바탕으로 KPI 정렬 · 연락체계 정비 · 조직 정비까지 한 번에 · 책임은
// 누가 지는가»). The REAL graphs/policies/liaison-map.yaml (actors · events · KPI tree) with a FIXTURE `rnr:` section (the 11-30 21:00 retro
// proposal, frozen here) — so the retro can change the live R&R without touching these literals; one check runs the real rnr too.
//   RNR-A-TWO-RED          — a domain with two A → rnr-a-many (the only error) · the real map's rnr lints 0 errors.
//   RNR-A-NONE-RED         — a domain with no A → rnr-a-none (the only error) · its KPI stage loses its owner.
//   RNR-IRREVERSIBLE-NO-D  — an irreversible decision without D → rnr-irreversible-no-d · decided by a loop → rnr-irreversible-d.
//   RNR-EVENT-CI-SUBSCRIBE — a new incident kind with only `domain:` → its bus lines go to that domain's R(but A) ⊕ C ⊕ I actors (groups
//                            never) · owner = A · a hand-written table that differs → rnr-event-drift.
//   RNR-KPI-OWNER-NOT-A    — a stage owner written ≠ A → rnr-kpi-owner · a non-A non-R actor holding the stage KPI → rnr-kpi-holder ·
//                            the A moves → the situation board's «가장 모자란 단계 → 주인» follows it.
//   RNR-SHOW-OP            — `eln rnr show OP` (any case) → the one sheet (A · KPI · R · D · C · I · events) · `eln rnr show 착지` · unknown → exit 2.
// Seeds pick the domain / stage / order. Expectations are literals (rule 11).
import { readFileSync } from 'node:fs';
import { Command } from 'commander';
import { stringify } from 'yaml';
import { fanoutLines, gapLine, LIAISON_MAP_PATH, lintRnr, parseLiaisonMap, readLoopAgentFacts, resolveLiaisonPolicy, situationFrom, type LiaisonMap } from '../../../kit/liaison/index.js';
import { registerRnrCommands } from '../../../cli/rnr-cli.js';
import { DEFAULT_ORG, mergeOrg } from '../../../org/org-map.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
const seeds = (ctx: SimWorldScenarioContext): number[] => [0, 1, 2, 3, 4].map(i => ctx.seed + i);
const done = (ctx: SimWorldScenarioContext, tag: string): SimWorldScenarioOutcome => { ctx.recorder.event(`sup:rnr:${tag}`, { engine: ctx.engine, seeds: 5 }); return { ok: true }; };
type Y = Record<string, any>;

/** The 11-30 21:00 retro proposal, frozen (the live YAML may change after the retro — these scenes do not). */
const FIXTURE_RNR = (): Y => ({
  groups: { HANDS: '손', TA: 'TA', AUTHOR: '작성 손', 'ALL-SEATS': '전 자리', COORDINATORS: '전 조율자' },
  domains: {
    공급: { kind: 'stage', A: 'BRD', R: ['BRD', 'OP'], D: { '판 범위': 'OP' }, C: ['DSP', 'TC'], I: ['HANDS'], space: 'board',
      action_rights: { commands: ['eln release checklist add', 'eln msg post'], ledgers: ['release-checklist'], policies: ['graphs/policies/throughput-targets.yaml'] } },
    배정: { kind: 'stage', A: 'DSP', R: ['DSP'], D: { '강제 배정': 'OP' }, C: ['BRD', 'GUARDIAN'], I: ['HANDS', 'OP'], space: 'dispatch',
      action_rights: { commands: ['eln work next', 'eln seat assign'], ledgers: ['stage-ledger/assign'], policies: ['graphs/policies/dispatch.yaml'] } },
    구현: { kind: 'stage', A: 'RUN-DOCTOR', R: ['HANDS', 'TA'], D: { '범위 변경': 'BRD' }, C: ['TC'], I: ['DSP'],
      action_rights: { commands: ['eln work who', 'eln msg post'], ledgers: ['fed-state'], policies: ['graphs/policies/hand-stuck.yaml'] } },
    // PIPELINE-RNR-ONE-STREAM (대표 12-02): pregate A = GATE-DESK (the dispatching door's owner) · GUARDIAN = C (supply)
    pregate: { kind: 'stage', A: 'GATE-DESK', R: ['GATE-DESK', 'HANDS'], C: ['GUARDIAN'], I: ['TRAIN-MANAGER', 'HANDS'],
      action_rights: { commands: ['eln job status', 'eln job dispatch'], ledgers: ['gate-desk-jobs', 'pregate-receipts'], policies: ['graphs/policies/job-kinds.yaml'] } },
    리뷰: { kind: 'stage', A: 'REVIEW-LOOP', R: ['REVIEW-LOOP'], D: { '보안 실결함 HOLD': 'REVIEW-LOOP' }, C: ['GUARDIAN'], I: ['AUTHOR'],
      action_rights: { commands: ['eln release checklist list', 'eln msg post'], ledgers: ['stage-ledger/review'], policies: ['graphs/policies/review-mix.yaml'] } },
    판정: { kind: 'stage', A: 'REVIEW-LOOP', R: ['REVIEW-LOOP'], D: { '정책 밖·보안 이의': 'OP' }, C: ['REVIEW-LOOP'], I: ['BRD', 'AUTHOR'],
      action_rights: { commands: ['eln release checklist status', 'eln msg post'], ledgers: ['release-checklist'], policies: ['graphs/policies/judge-standards.yaml'] } },
    착지: { kind: 'stage', A: 'TRAIN-MANAGER', R: ['TRAIN-MANAGER'], D: { '직권 착지': ['OP', 'CROWN'] }, irreversible: ['직권 착지'],
      C: ['GUARDIAN'], I: ['REVIEW-LOOP', 'RELEASE-ROCKET'], duty: 'landing',
      action_rights: { commands: ['eln work block', 'eln msg post'], ledgers: ['land-graph', 'fed-state'], policies: ['graphs/policies/ta-land.yaml'] } },
    레일: { kind: 'stage', A: 'RELEASE-ROCKET', R: ['RELEASE-ROCKET'], D: { 되돌림: 'RELEASE-ROCKET', '판 발행': 'OP' }, irreversible: ['판 발행'],
      C: ['GUARDIAN'], I: ['ALL-SEATS'], duty: 'release-supervision', space: 'release',
      action_rights: { commands: ['eln release status', 'eln msg post'], ledgers: ['stage-ledger/rail'], policies: ['graphs/policies/stage-ledger/rail.yaml'] } },
    'LLM 배분': { kind: 'resource', A: 'GUARDIAN', D: { '비용 상한': 'CROWN', '새 공급자': 'CROWN' }, irreversible: ['비용 상한', '새 공급자'],
      C: ['DSP', 'REVIEW-LOOP'], I: ['OP'], duty: 'resource-supervision', space: 'resource',
      action_rights: { commands: ['eln world facts', 'eln seat boot'], ledgers: ['resource-facts'], policies: ['graphs/policies/authoring-llm.yaml'] } },
    '머신 관리': { kind: 'resource', A: 'GUARDIAN', D: { '편입·방출': 'OP' }, irreversible: ['편입·방출'], I: ['DSP', 'TRAIN-MANAGER'],
      action_rights: { commands: ['eln world facts', 'eln msg post'], ledgers: ['resource-facts'], policies: ['graphs/policies/burst-actuators.yaml'] } },
    '본부 이사': { kind: 'resource', A: 'OP', R: ['GUARDIAN'], D: { 이사: 'OP' }, irreversible: ['이사'], I: ['COORDINATORS', 'CROWN'],
      action_rights: { non_executing: true, reason: '실행은 R(GUARDIAN)에 위임 · OP는 계획·이사 결정(D)만 담당' } },
  },
});
const STAGES = ['공급', '배정', '구현', 'pregate', '리뷰', '판정', '착지', '레일'] as const;
const IRREVERSIBLE = ['착지:직권 착지', '레일:판 발행', 'LLM 배분:비용 상한', '머신 관리:편입·방출', '본부 이사:이사'] as const;

const realYaml = (): Y => resolveLiaisonPolicy(readFileSync(LIAISON_MAP_PATH, 'utf8'));
/** The real map with the fixture rnr, then `edit` applied to the raw YAML object. */
function mapWith(edit: (y: Y) => void = () => {}, rnr: Y | null = FIXTURE_RNR()): LiaisonMap {
  const y = realYaml();
  if (rnr) {
    y.rnr = rnr;
    y.kpi_tree.stages = (y.kpi_tree.stages as Y[]).filter(s => (STAGES as readonly string[]).includes(String(s.stage)));
    // The fixture models the 11-30 retro's domains only: a later real board row on a stage outside STAGES (배정-전환) and a later
    // real event on a domain outside the fixture (임시 본부·비상 승격) are not part of this world — drop them, don't refuse the map.
    if (Array.isArray(y.situation_board)) {
      y.situation_board = (y.situation_board as Y[]).filter(r => r.stage == null || (STAGES as readonly string[]).includes(String(r.stage)));
    }
    const domains = new Set(Object.keys((rnr.domains ?? {}) as Y));
    for (const [kind, ev] of Object.entries((y.events ?? {}) as Record<string, Y>)) {
      if (ev && ev.domain != null && !domains.has(String(ev.domain))) delete (y.events as Y)[kind];
    }
  }
  edit(y);
  const { map, errors } = parseLiaisonMap(stringify(y));
  if (!map) throw new Error(`map refused: ${errors.join(' · ')}`);
  return map;
}
const loopKpis = (() => { let m: Map<string, string[]> | null = null; return () => (m ??= new Map(readLoopAgentFacts(undefined, d => DEFAULT_ORG.duties[d] ?? null).map(l => [l.address.toUpperCase(), Object.keys(l.kpis)]))); })();
/** The effective org of today's federation.yaml (landing → TRAIN-MANAGER) — a fixture, not the live file. */
const ORG = mergeOrg({ duties: { landing: 'TRAIN-MANAGER' } }).org;
const errorsOf = (map: LiaisonMap): string[] => lintRnr({ map, loopKpis: loopKpis(), org: ORG, defaultOrg: DEFAULT_ORG }).filter(f => f.level === 'error').map(f => f.code);

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'RNR-A-TWO-RED',
    title: 'two A on a domain → rnr-a-many only · the real rnr lints 0 errors',
    async run(ctx) {
      for (const seed of seeds(ctx)) {
        const live = mapWith(() => {}, null);
        const real = lintRnr({ map: live, loopKpis: loopKpis(), org: ORG, defaultOrg: DEFAULT_ORG }).filter(f => f.level === 'error');
        if (real.length) return fail('real-rnr', `seed ${seed}: ${JSON.stringify(real)}`);
        if (!same(errorsOf(mapWith()), [])) return fail('fixture-clean', `seed ${seed}: ${JSON.stringify(errorsOf(mapWith()))}`);
        const id = STAGES[seed % STAGES.length]!;
        const map = mapWith(y => { const d = y.rnr.domains[id]; d.A = [d.A, d.A === 'OP' ? 'GUARDIAN' : 'OP']; });
        const f = lintRnr({ map, loopKpis: loopKpis(), org: ORG, defaultOrg: DEFAULT_ORG }).filter(x => x.level === 'error');
        if (!same(f.map(x => x.code), ['rnr-a-many']) || !f[0]!.message.startsWith(`rnr.${id}: A `)) return fail('a-many', `seed ${seed} ${id}: ${JSON.stringify(f)}`);
      }
      return done(ctx, 'a-two');
    },
  },
  {
    id: 'RNR-A-NONE-RED',
    title: 'no A on a domain → rnr-a-none only · its KPI stage has no owner',
    async run(ctx) {
      for (const seed of seeds(ctx)) {
        const id = STAGES[(seed * 3) % STAGES.length]!;
        const map = mapWith(y => { delete y.rnr.domains[id].A; });
        if (!same(errorsOf(map), ['rnr-a-none'])) return fail('a-none', `seed ${seed} ${id}: ${JSON.stringify(errorsOf(map))}`);
        const owner = map.kpiTree.stages.find(s => s.stage === id)?.owner;
        if (owner !== '') return fail('stage-owner', `seed ${seed} ${id}: owner ${owner}`);
      }
      return done(ctx, 'a-none');
    },
  },
  {
    id: 'RNR-IRREVERSIBLE-NO-D',
    title: 'irreversible decision without D → rnr-irreversible-no-d · decided by a loop → rnr-irreversible-d',
    async run(ctx) {
      for (const seed of seeds(ctx)) {
        const [id, decision] = IRREVERSIBLE[seed % IRREVERSIBLE.length]!.split(':') as [string, string];
        const noD = mapWith(y => { delete y.rnr.domains[id].D[decision]; });
        if (!same(errorsOf(noD), ['rnr-irreversible-no-d'])) return fail('no-d', `seed ${seed} ${id}/${decision}: ${JSON.stringify(errorsOf(noD))}`);
        const byLoop = mapWith(y => { y.rnr.domains[id].D[decision] = 'TRAIN-MANAGER'; });
        if (!same(errorsOf(byLoop), ['rnr-irreversible-d'])) return fail('by-loop', `seed ${seed} ${id}/${decision}: ${JSON.stringify(errorsOf(byLoop))}`);
      }
      return done(ctx, 'irreversible');
    },
  },
  {
    id: 'RNR-EVENT-CI-SUBSCRIBE',
    title: 'an incident kind with only domain → R(but A) ⊕ C ⊕ I actors hear it · owner = A · a differing hand table → rnr-event-drift',
    async run(ctx) {
      const want: Record<string, { owner: string; to: string[] }> = {
        공급: { owner: 'BRD', to: ['OP', 'DSP', 'TC'] },
        배정: { owner: 'DSP', to: ['BRD', 'GUARDIAN', 'OP'] },
        구현: { owner: 'RUN-DOCTOR', to: ['TC', 'DSP'] },
        리뷰: { owner: 'REVIEW-LOOP', to: ['GUARDIAN'] },
        판정: { owner: 'REVIEW-LOOP', to: ['BRD'] },
        착지: { owner: 'TRAIN-MANAGER', to: ['GUARDIAN', 'REVIEW-LOOP', 'RELEASE-ROCKET'] },
      };
      for (const seed of seeds(ctx)) {
        const id = Object.keys(want)[seed % 6]!;
        const kind = `sim-ev-${seed}`;
        const map = mapWith(y => { y.events[kind] = { match: `^${kind}:`, domain: id }; });
        const ev = map.events.find(e => e.kind === kind)!;
        if (ev.owner !== want[id]!.owner || !same(ev.subscribers, want[id]!.to)) return fail('derived', `seed ${seed} ${id}: ${ev.owner} ${JSON.stringify(ev.subscribers)}`);
        const lines = fanoutLines(map, { key: `${kind}:${seed}`, state: 'opened', owner: ev.owner, detail: `seed ${seed}`, since: `s${seed}` });
        if (!same(lines.map(l => l.to), want[id]!.to) || !lines.every(l => l.body.includes(`주인 ${want[id]!.owner}`))) return fail('fanout', `seed ${seed} ${id}: ${JSON.stringify(lines.map(l => l.to))}`);
        if (!same(errorsOf(map), [])) return fail('clean', `seed ${seed}: ${JSON.stringify(errorsOf(map))}`);
        const drift = mapWith(y => { y.events[kind] = { match: `^${kind}:`, domain: id, subscribers: ['OP', 'MK'] }; });
        if (!same(errorsOf(drift), ['rnr-event-drift'])) return fail('drift', `seed ${seed} ${id}: ${JSON.stringify(errorsOf(drift))}`);
      }
      const stall = mapWith().events.find(e => e.kind === 'land-stall')!;
      if (stall.owner !== 'TRAIN-MANAGER' || !same(stall.subscribers, ['GUARDIAN', 'REVIEW-LOOP', 'RELEASE-ROCKET', 'DSP', 'BRD', 'OP'])) return fail('land-stall', JSON.stringify(stall.subscribers));
      return done(ctx, 'event-ci');
    },
  },
  {
    id: 'RNR-KPI-OWNER-NOT-A',
    title: 'stage owner written ≠ A → rnr-kpi-owner · a non-A non-R actor holds the stage KPI → rnr-kpi-holder · gap line follows the A',
    async run(ctx) {
      const held: Array<[string, string, 'at_least' | 'at_most']> = [['공급', 'ready_cells', 'at_least'], ['배정', 'idle_hands_with_ready_cells', 'at_most'],
        ['pregate', 'pregate_waiting', 'at_most'], ['판정', 'greens_per_hour', 'at_least'], ['착지', 'lands_per_hour', 'at_least']];
      for (const seed of seeds(ctx)) {
        const [stage, kpi, dir] = held[seed % held.length]!;
        const other = stage === '공급' ? 'GUARDIAN' : 'OP';
        const owned = mapWith(y => { y.kpi_tree.stages.find((s: Y) => s.stage === stage).owner = other; });
        if (!same(errorsOf(owned), ['rnr-kpi-owner'])) return fail('owner', `seed ${seed} ${stage}: ${JSON.stringify(errorsOf(owned))}`);
        const holder = mapWith(y => { y.actors.TC.kpis = { [kpi]: dir }; });
        if (!same(errorsOf(holder), ['rnr-kpi-holder'])) return fail('holder', `seed ${seed} ${stage}: ${JSON.stringify(errorsOf(holder))}`);
        const s = situationFrom({ now: `2026-11-30T21:3${seed % 10}:00.000Z`, targets: { landsPerH: 20, greensPerH: 10 }, landsLastHour: 2, greensLastHour: 10,
          land: { readyToLand: 1, slots: 2 }, hands: { free: [], holdingIdle: [] }, frozen: [], readyCells: 0, awaitingPregate: [] });
        if (gapLine(mapWith(), s) !== '가장 모자란 단계 = 공급 → 주인 BRD · ready_cells 0 (기준 ≥ 20)') return fail('gap', `seed ${seed}: ${gapLine(mapWith(), s)}`);
        const moved = mapWith(y => { y.rnr.domains['공급'].A = 'DSP'; });
        if (gapLine(moved, s) !== '가장 모자란 단계 = 공급 → 주인 DSP · ready_cells 0 (기준 ≥ 20)') return fail('gap-follows-a', `seed ${seed}: ${gapLine(moved, s)}`);
      }
      return done(ctx, 'kpi-owner');
    },
  },
  {
    id: 'RNR-SHOW-OP',
    title: '`eln rnr show OP` → the one sheet · `eln rnr show 착지` → A·R·D·C·I · unknown target → exit 2',
    async run(ctx) {
      const map = mapWith(y => { y.actors.OP.area = "HQ coordination"; });
      const run = async (args: string[]) => {
        const out: string[] = []; const errs: string[] = []; let code = 0;
        const prog = new Command(); prog.exitOverride();
        registerRnrCommands(prog, { log: s => out.push(s), error: s => errs.push(s), setExit: c => { code = c; }, load: () => map });
        await prog.parseAsync(['node', 'x', 'rnr', 'show', ...args]);
        return { out, errs, code };
      };
      const opActor = map.actors.get('OP')!;
      const opEvents = map.events.filter(e => e.owner === 'OP' || e.subscribers.includes('OP')).map(e => `${e.kind}${e.owner === 'OP' ? '(주인)' : ''}`);
      if (!opEvents.includes('land-stall') || !opEvents.includes('voice-folded(주인)')) return fail('op-events', JSON.stringify(opEvents));
      const OP_SHEET = [
        `책임 지도 · OP (${opActor.kind} · ${opActor.area}) · 답함 SLA ${opActor.slaMin}분 · 위 ${opActor.up}`,
        'A(책임) 본부 이사',
        '행동권(선언) 비실행 본부 이사(실행은 R(GUARDIAN)에 위임 · OP는 계획·이사 결정(D)만 담당)',
        'KPI —',
        'R(실행) 공급',
        'D(결정) 판 범위(공급) · 강제 배정(배정) · 정책 밖·보안 이의(판정) · 직권 착지(착지 · 비가역) · 판 발행(레일 · 비가역) · 편입·방출(머신 관리 · 비가역) · 이사(본부 이사 · 비가역)',
        'C(협의) —',
        'I(알림) 배정 · LLM 배분',
        `받는 사건 ${opEvents.join(' · ')}`,
      ];
      const LAND = [
        'R&R · 착지 (단계)',
        'A(책임) LAND · KPI lands_per_hour',
        '행동권(선언) 명령 eln work block · eln msg post · 원장 land-graph · fed-state · 정책 graphs/policies/ta-land.yaml',
        'R(실행) LAND',
        'D(결정) 직권 착지 = OP/CROWN(비가역)',
        'C(협의) GUARDIAN',
        'I(알림) REVIEW · RELEASE',
        '사건 land-stall → GUARDIAN · REVIEW · RELEASE · DISPATCH · SUPPLY · OP · land-refusal → GUARDIAN · REVIEW · RELEASE · DISPATCH',
      ];
      for (const seed of seeds(ctx)) {
        const who = seed % 2 ? 'op' : 'OP';
        const a = await run([who]);
        if (a.code !== 0 || !same(a.out, OP_SHEET)) return fail('op-sheet', `seed ${seed}: ${JSON.stringify(a)}`);
        const b = await run(['착지']);
        if (b.code !== 0 || !same(b.out, LAND)) return fail('land-sheet', `seed ${seed}: ${JSON.stringify(b.out)}`);
        const c = await run([`NOBODY-${seed}`]);
        if (c.code !== 2 || !c.errs[0]?.startsWith(`rnr: «NOBODY-${seed}» is neither a domain (공급 · 배정 · 구현 · pregate`)) return fail('unknown', `seed ${seed}: ${JSON.stringify(c)}`);
      }
      return done(ctx, 'show-op');
    },
  },
];
