// LOOP-AGENT v3 executor kind `ta-land.observe` — TA-LAND-NORMALIZE (대표 11-30 05:2x «TA 정상화 … 책임소재 … 액션이 없지 않도록»).
// A whole body as ONE shared kind (no per-agent TS): graphs/triggers/ta-land-rate.yaml runs it, owned by loop:run-doctor (its
// agent.yaml supervises: ta-land-rate · KPI ta_land_rate).
//
// observe = the harness finish metrics (src/loops/orchestrator/finish-rate.ts measureFinish: 24h launched harness runs ⊕
//   merged self-impl/ PRs → landingRate) ⊕ the autopsy ledger (the death classes the autopsy graph already wrote) → kit/ta-land
//   class counts → one kit/case-ledger case per class (domain ta-land) → KPI ta_land_rate (null when unmeasured — never 0).
// plan = kit/ta-land planTaLand: prescribe (the class's graph from graphs/policies/ta-land.yaml runs once more through the
//   trigger registry — run-supervisor closes zombies · run-doctor re-runs infra deaths · autopsy re-classifies) → the same class
//   pattern_repeat times → ONE upstream cell (owner = pack cell.owner · TC) → the class left the window → the case closes.
//
// 세 얼굴: 관측 = finish metrics ⊕ autopsy rows ⊕ the case ledger / 판단 근거 = body.policies (pn) ⊕ the pack / 수복과 인계 = the
//   ladder above · a rate below ta_land_rate_min past escalate_after_min = the runtime's one KPI card to the graph owner (TC).
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import type { BodyEnv } from '../registry.js';
import type { ActionResult, AgentBody, Observation, PlannedAction, Subject } from '../runtime.js';
import { pn } from '../policy-context.js';
import { agentHome } from '../memory.js';
import { moveCase, noteCase, openCase, readCases, type Case } from '../../kit/case-ledger/index.js';
import { parseTaLandPack, patternCounts, planTaLand, rateLine, taLandPolicy, type ClassEpisode, type DeathRow, type TaLandPack, type TaStep } from '../../kit/ta-land/index.js';

export const TA_LAND_KIND = 'ta-land.observe';
export const TA_CASE_DOMAIN = 'ta-land';
const REPO = resolve(import.meta.dir, '../../..');
export const taLandPackPath = (root = REPO): string => join(root, 'graphs', 'policies', 'ta-land.yaml');

export interface TaFinish { readonly launched: number | null; readonly landed: number | null; readonly landingRate: number | null; readonly reasons?: Record<string, string | undefined> }
export interface TaLandDeps {
  pack(): TaLandPack;
  finish(now: Date): TaFinish | null;
  /** The autopsy ledger's classified deaths · null = unreadable. */
  deaths(): readonly DeathRow[] | null;
  /** A cell already opened for this class (the autopsy's own · or ours) — its id, else null. */
  existingCell(cls: string): string | null;
  cellsToday(now: Date): number;
  refire(trigger: string, reason: string, now: Date): { ok: boolean; line: string };
  openCell(cellId: string, owner: string, priority: string, title: string, body: string, source: string): { ok: boolean; line: string };
}

const caseId = (cls: string) => `cls:${cls}`;
export const classEpisodeOf = (c: Case): ClassEpisode => ({
  cls: c.id.replace(/^cls:/u, ''), state: c.state, prescribed: (c.meta as { prescribed?: boolean }).prescribed === true, cell: typeof c.meta.cell === 'string' ? c.meta.cell : null,
});

export function createTaLandBody(env: BodyEnv, deps: TaLandDeps = liveTaLandDeps(env)): AgentBody {
  const by = `loop:${env.card.id}`;
  let steps: TaStep[] = []; let counts = new Map<string, DeathRow[]>(); let pack: TaLandPack | null = null;
  const cases = () => readCases(env.stateRoot, TA_CASE_DOMAIN).filter(c => c.id.startsWith('cls:'));

  const observe = (ctx: { now: Date }): Observation => {
    const p = taLandPolicy(pn);
    pack = deps.pack();
    const m = deps.finish(ctx.now);
    const deaths = deps.deaths();
    counts = deaths ? patternCounts(deaths, pack, p, ctx.now) : new Map();
    for (const [cls, rows] of counts) {
      openCase(env.stateRoot, { domain: TA_CASE_DOMAIN, id: caseId(cls), subject: `TA 꼴 ${cls}`, owner: env.card.address, slaMin: p.patternWindowH * 60, by,
        why: `${cls} ${rows.length}회 (${rows.slice(-3).map(r => r.ref).join(' ')})`, meta: { prescribed: false, cell: null } }, ctx.now);
    }
    const episodes = cases().filter(c => c.state !== 'resolved').map(classEpisodeOf);
    steps = deaths ? planTaLand(counts, episodes, pack, p, deps.cellsToday(ctx.now), cls => episodes.find(e => e.cls === cls)?.cell ?? deps.existingCell(cls)) : [];
    const subjects: Subject[] = [...counts].map(([cls, rows]) => ({ id: cls, kind: rows.length >= p.patternRepeat ? 'repeat-class' : 'death-class', summary: `${cls} ${rows.length}회 — ${rows.slice(-3).map(r => r.ref).join(' ')}` }));
    const top = [...counts].sort((a, b) => b[1].length - a[1].length).slice(0, 4).map(([c, r]) => `${c}×${r.length}`).join(' · ');
    const facts = [
      m ? rateLine(m, p) : 'TA 착지율 모름 — finish 측정 실패',
      `막힌 꼴 ${counts.size}${top ? ` (${top})` : ''}${deaths ? '' : ' · 부검 원장 읽기 실패'} · 사다리 ${steps.map(s => `${s.action}:${s.cls}`).join(', ') || '없음'}`,
    ];
    return { kpi: m?.landingRate ?? null, subjects, facts };
  };

  const plan: AgentBody['plan'] = (): PlannedAction[] => steps.map(s => ({ action: s.action, target: s.cls, why: s.why }));
  const stepOf = (action: TaStep['action'], cls: string) => steps.find(s => s.action === action && s.cls === cls) ?? null;
  const caseOf = (cls: string) => cases().find(c => c.id === caseId(cls)) ?? null;

  const actions: AgentBody['actions'] = {
    prescribe: {
      describe: '막힌 꼴의 처방 — 정책 팩(graphs/policies/ta-land.yaml)이 그 꼴에 붙인 그래프를 트리거 레지스트리로 한 번 다시 돌린다(좀비 닫기 · 기반 재실행 · 재분류) · 꼴 사건마다 한 번',
      run(cls, ctx): ActionResult {
        const s = stepOf('prescribe', cls); const c = caseOf(cls);
        if (!s || s.action !== 'prescribe' || !c) return { ok: false, line: `${cls}: 방금 사다리에 처방이 없다` };
        const r = deps.refire(s.trigger, `ta-land: ${s.why}`.slice(0, 280), ctx.now);
        if (r.ok) moveCase(env.stateRoot, TA_CASE_DOMAIN, c.id, 'acting', { by, why: `처방 ${s.trigger} — ${r.line}`.slice(0, 300), meta: { prescribed: true, trigger: s.trigger } }, ctx.now);
        return { ok: r.ok, line: `${cls}: ${r.line}`, ref: `trigger:${s.trigger}`, ...(r.ok ? { undo: '없음 — 레지스트리 요청 한 번(그 그래프의 자기 문)' } : {}) };
      },
    },
    'upstream-cell': {
      describe: '같은 꼴이 ‹ta_pattern_repeat›회 — 그 꼴이 생기는 구조를 고치는 상류 칸 하나(주인 = 팩 cell.owner) · 꼴당 한 칸 · 하루 ‹ta_cells_per_day›칸 · 되돌림 eln release checklist rm <칸>',
      run(cls, ctx): ActionResult {
        const s = stepOf('upstream-cell', cls); const c = caseOf(cls);
        if (!s || s.action !== 'upstream-cell' || !c || !pack) return { ok: false, line: `${cls}: 방금 사다리에 상류 칸이 없다` };
        const rows = counts.get(cls) ?? [];
        const refs = rows.slice(-6).map(r => r.ref).join(' ');
        const r = deps.openCell(s.cellId, pack.cell.owner, pack.cell.priority, `[TA 착지] ${cls} 반복 ${rows.length}회 — 상류 구조 수리`,
          `run-doctor(ta-land-rate): ${taLandPolicy(pn).patternWindowH}h 안 같은 꼴 ${cls} ${rows.length}회 — 사례 ${refs}. 처방(그래프 재실행)을 반복하지 말고 이 꼴이 생기는 하니스·착지 구조를 고친다. 비율: eln loop body ta-land-rate status`, `loop:${env.card.id} ${refs}`);
        if (r.ok) {
          noteCase(env.stateRoot, TA_CASE_DOMAIN, c.id, { by, why: `상류 칸 ${s.cellId} (${pack.cell.owner})`, refs: [`cell:${s.cellId}`], meta: { cell: s.cellId } }, ctx.now);
          moveCase(env.stateRoot, TA_CASE_DOMAIN, c.id, 'escalated', { by, why: `상류 칸 ${s.cellId} 주인 ${pack.cell.owner}`, refs: [`cell:${s.cellId}`] }, ctx.now);
        }
        return { ok: r.ok, line: `${cls}: ${r.line}`, ref: `cell:${s.cellId}`, ...(r.ok ? { undo: `eln release checklist rm ${s.cellId}` } : {}) };
      },
    },
    settle: {
      describe: '창에서 사라진 꼴의 사건을 닫는다(기록)',
      run(cls, ctx): ActionResult {
        const c = caseOf(cls);
        if (!c || c.state === 'resolved') return { ok: true, line: `${cls}: 이미 닫힘` };
        moveCase(env.stateRoot, TA_CASE_DOMAIN, c.id, 'resolved', { by, why: `${cls} 창에서 사라짐` }, ctx.now);
        return { ok: true, line: `${cls}: 사건 닫음` };
      },
    },
  };
  return { observe, plan, actions };
}

// ── live doors (the existing ones) ───────────────────────────────────────────────────────────────────────────────────
export function liveTaLandDeps(env: BodyEnv): TaLandDeps {
  const stateRoot = env.stateRoot;
  const autopsyHome = agentHome(stateRoot, 'autopsy');
  const jsonl = <T>(p: string): T[] | null => {
    try { return existsSync(p) ? readFileSync(p, 'utf8').split('\n').filter(Boolean).flatMap(l => { try { return [JSON.parse(l) as T]; } catch { return []; } }) : []; } catch { return null; }
  };
  const ownCells = () => readCases(stateRoot, TA_CASE_DOMAIN).flatMap(c => typeof c.meta.cell === 'string' ? [{ cls: c.id.replace(/^cls:/u, ''), cell: c.meta.cell, at: c.updatedAt }] : []);
  return {
    pack: () => parseTaLandPack(parse(readFileSync(taLandPackPath(), 'utf8'))),
    finish(now) {
      try {
        const { measureFinish } = require('../../loops/orchestrator/finish-rate.js') as typeof import('../../loops/orchestrator/finish-rate.js');
        const m = measureFinish({}, now);
        return { launched: m.launched, landed: m.landed, landingRate: m.landingRate, reasons: m.reasons };
      } catch { return null; }
    },
    deaths() {
      const rows = jsonl<DeathRow & { removed?: boolean }>(join(autopsyHome, 'autopsy.jsonl'));
      if (!rows) return null;
      const gone = new Set(rows.filter(r => r.removed).map(r => r.id));
      const latest = new Map<string, DeathRow>();
      for (const r of rows) if (!r.removed && !gone.has(r.id) && typeof r.cls === 'string') latest.set(r.id, r);
      return [...latest.values()];
    },
    existingCell(cls) {
      const autopsy = (jsonl<{ cls: string; cellId: string; removed?: boolean }>(join(autopsyHome, 'cells.jsonl')) ?? []).filter(c => !c.removed).find(c => c.cls === cls);
      return autopsy?.cellId ?? ownCells().find(c => c.cls === cls)?.cell ?? null;
    },
    cellsToday: now => ownCells().filter(c => now.getTime() - Date.parse(c.at) < 86_400_000).length, // 출처: ta_cells_per_day = 하루(24h) 창
    refire(trigger, reason, now) {
      try {
        const reg = require('../../loops/trigger-registry.js') as typeof import('../../loops/trigger-registry.js');
        const db = reg.openTriggerRegistry(stateRoot);
        try {
          const r = reg.requestFire(db, trigger, now, reason);
          return r ? { ok: true, line: `레지스트리에 ${trigger} 실행 요청 (창 ${r.window.slice(11, 16)}Z)` } : { ok: false, line: `${trigger}: 레지스트리가 받지 않음(없음 · retired · 이 창에 이미 있음)` };
        } finally { db.close(); }
      } catch (e) { return { ok: false, line: `${trigger}: 레지스트리 열기 실패 — ${e instanceof Error ? e.message.slice(0, 120) : String(e)}` }; }
    },
    openCell(cellId, owner, priority, title, body, source) {
      try {
        const { spawnElanousSync } = require('../../instance/spawn-elanous.js') as typeof import('../../instance/spawn-elanous.js');
        const r = spawnElanousSync(['release', 'checklist', 'add', cellId, title, '--made-by', 'ta-land', '--owner', owner, '--kind', 'code', '--priority', priority, '--body', body, '--source', source],
          { encoding: 'utf8', timeout: 60_000, env: { ...process.env, ELANOUS_TRACK: 'OP' } });
        const tail = `${r.stdout ?? ''}${r.stderr ?? ''}`.trim().split('\n').slice(-1)[0] ?? '';
        return r.status === 0 ? { ok: true, line: `칸 ${cellId} 추가 (주인 ${owner})` } : { ok: false, line: `칸 ${cellId} 추가 실패 rc=${r.status} ${tail.slice(0, 160)}` };
      } catch (e) { return { ok: false, line: `칸 추가 실패 — ${e instanceof Error ? e.message : String(e)}` }; }
    },
  };
}
