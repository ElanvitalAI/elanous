import { organId } from '../../loop-agent/organ-id.js';
// kit/pipeline live ports — PIPELINE-RNR-ONE-STREAM. The contract file · the board from the live files (op-phase ledger ⊕ the
// guardian's stage-slots.json ⊕ the knob overlay) · the lint facts · the COS step (stage capacity → desired row · OP first-class card).
// Fail-open everywhere a reader sits on a hot path (situation · COS tick): unreadable = null / no line · the lint is fail-closed.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { elanousStateRoot } from '../../autopilot/state-paths.js';
import { decideStageCapacity, foldPipelineBoard, lintPipelineContract, parsePipelineContract, type BoardSources, type LaneDemand, type PipelineBoard, type PipelineContract, type PipelineFinding, type StageCapacityDecision } from './index.js';

const MS_PER_MINUTE = 60_000; // not-policy: one minute in ms (unit conversion)
export const REPO_ROOT = resolve(import.meta.dir, '../../..');
export const PIPELINE_CONTRACT_PATH = join(REPO_ROOT, 'graphs', 'contracts', 'pipeline.yaml');

const mtime = (p: string): number => { try { return statSync(p).mtimeMs; } catch { return -1; } };
let memo: { path: string; m: number; v: PipelineContract | null } | null = null;
/** The contract (mtime-cached) · null = unreadable or invalid (readers fail open; `eln federation lint` reports why). */
export function loadPipelineContract(path = PIPELINE_CONTRACT_PATH): PipelineContract | null {
  const m = mtime(path);
  if (memo && memo.path === path && memo.m === m) return memo.v;
  let v: PipelineContract | null = null;
  try { v = parsePipelineContract(readFileSync(path, 'utf8')).contract; } catch { v = null; }
  memo = { path, m, v };
  return v;
}

const readJson = (p: string): unknown => { try { return JSON.parse(readFileSync(p, 'utf8')) as unknown; } catch { return null; } };

/** COS-CAP-CARD-LANE-MIX: GATE-DESK's own lane for a pipeline stage from its scale tick (<stateRoot>/gate-desk/last-scale.json ·
 *  lanes[] rows · the per-jobKind sub-rows repeat their lane and are skipped). Pure over the parsed file · null = no such lane / unreadable. */
export function deskLaneDemand(lastScale: unknown, stage: string): LaneDemand | null {
  const o = (lastScale ?? {}) as { at?: unknown; lanes?: unknown };
  if (typeof o.at !== 'string' || !Array.isArray(o.lanes)) return null;
  const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const rows = o.lanes.filter((l): l is Record<string, unknown> => !!l && typeof l === 'object' && (l as { lane?: unknown }).lane === stage && (l as { jobKind?: unknown }).jobKind === undefined);
  if (!rows.length) return null;
  const sum = (k: string): number | null => { const v = rows.map(r => num(r[k])); return v.every(x => x === null) ? null : v.reduce<number>((a, x) => a + (x ?? 0), 0); };
  const queued = sum('queued');
  return queued === null ? null : { queued, running: sum('running'), needSlots: sum('needSlots'), at: o.at };
}

/** The board sources from the live files (the same ones the guardian · COS · situation read). */
export function liveBoardSources(stateRoot: string, now: number): BoardSources | null {
  try {
    const op = require('../op-phase/live.js') as typeof import('../op-phase/live.js');
    const opk = require('../op-phase/index.js') as typeof import('../op-phase/index.js');
    const sl = require('../stage-slots/live.js') as typeof import('../stage-slots/live.js');
    const { policy, active, rows } = op.liveActive(stateRoot, now, { write: false });
    const defs = op.liveAgentDefs(policy);
    const desiredRow = rows.find(r => r.type === 'desired' && r.id === active.desiredId) ?? null;
    let deskScale: unknown;
    let deskRead = false;
    return {
      now, phase: active.phase, targets: active.targets, rows: rows as unknown as BoardSources['rows'], slots: readJson(sl.stageSlotsSnapshotPath(stateRoot)),
      lane: (actor, stage) => {
        if (actor !== 'GATE-DESK') return null;
        if (!deskRead) { deskScale = readJson(join(stateRoot, 'gate-desk', 'last-scale.json')); deskRead = true; }
        return deskLaneDemand(deskScale, stage);
      },
      knob: (actor, name) => {
        const base = defs.bases[actor]?.[name];
        if (typeof base !== 'number') return null;
        const sub = defs.subs.find(s => s.actor === actor);
        const decided = active.knobs[actor]?.[name];
        const value = sub ? opk.knobValue(sub, active, name, base) : typeof decided === 'number' ? decided : base;
        return { value, desiredId: typeof decided === 'number' ? active.desiredId : null, desiredAt: typeof decided === 'number' && desiredRow ? desiredRow.at : null };
      },
    };
  } catch { return null; }
}

/** The board now · null = no contract / unreadable sources. */
export function livePipelineBoard(stateRoot = elanousStateRoot(), now = Date.now()): PipelineBoard | null {
  const c = loadPipelineContract();
  if (!c) return null;
  const src = liveBoardSources(stateRoot, now);
  return src ? foldPipelineBoard(c, src) : null;
}

// ── lint facts (eln federation lint) ─────────────────────────────────────────────────────────────────────────────────────

export interface AgentContractFacts { readonly address: string; readonly kpis: readonly string[]; readonly policies: readonly string[]; readonly contractStages: readonly string[] }
/** graphs/loop-agents/*\/agent.yaml: address · KPI names · numeric policy keys · contract stage refs. */
export function readAgentContractFacts(repoRoot = REPO_ROOT): Map<string, AgentContractFacts> {
  const out = new Map<string, AgentContractFacts>();
  const dir = join(repoRoot, 'graphs', 'loop-agents');
  let ids: string[] = [];
  try { ids = readdirSync(dir).filter(d => existsSync(join(dir, d, 'agent.yaml'))); } catch { return out; }
  for (const id of ids) {
    try {
      const y = parse(readFileSync(join(dir, id, 'agent.yaml'), 'utf8')) as Record<string, unknown>;
      const ident = (y.identity ?? {}) as { id?: unknown; address?: unknown };
      const address = String(ident.address ?? ident.id ?? id).toUpperCase();
      const kpis = (Array.isArray(y.kpis) ? y.kpis : []).map(k => (k && typeof k === 'object' ? (k as { name?: unknown }).name : null)).filter((x): x is string => typeof x === 'string');
      const policies = Object.keys((y.policies ?? {}) as Record<string, unknown>);
      const c = (y.contract ?? null) as { file?: unknown; stage?: unknown } | null;
      const contractStages = c && c.file === 'graphs/contracts/pipeline.yaml' && typeof c.stage === 'string' ? [c.stage] : [];
      out.set(address, { address, kpis, policies, contractStages });
    } catch { /* agent.yaml lint reports it */ }
  }
  return out;
}

/** The contract against the live repo files — `eln federation lint` rows. `map` = the parsed liaison map. */
export function pipelineLintFindings(map: import('../liaison/index.js').LiaisonMap, repoRoot = REPO_ROOT): PipelineFinding[] {
  let text: string;
  try { text = readFileSync(join(repoRoot, 'graphs', 'contracts', 'pipeline.yaml'), 'utf8'); } catch { return [{ level: 'error', code: 'pipeline-contract', message: 'graphs/contracts/pipeline.yaml unreadable' }]; }
  const { contract, errors } = parsePipelineContract(text);
  if (!contract) return errors.map(message => ({ level: 'error' as const, code: 'pipeline-contract', message }));
  const agents = readAgentContractFacts(repoRoot);
  let routing: import('../decision-routing/index.js').DecisionRouting | null = null;
  try { routing = (require('../decision-routing/index.js') as typeof import('../decision-routing/index.js')).parseDecisionRouting(readFileSync(join(repoRoot, 'graphs', 'policies', 'decision-routing.yaml'), 'utf8')).routing; } catch { routing = null; }
  let slots: Record<string, unknown> = {};
  try { slots = ((parse(readFileSync(join(repoRoot, 'graphs', 'policies', 'stage-slots.yaml'), 'utf8')) as { stages?: Record<string, unknown> }).stages ?? {}); } catch { slots = {}; }
  let stale: number | null = null;
  try { const v = (parse(readFileSync(join(repoRoot, 'graphs', 'policies', 'op-phase.yaml'), 'utf8')) as { observed?: { stale_after_min?: unknown } }).observed?.stale_after_min; stale = typeof v === 'number' ? v : null; } catch { stale = null; }
  return lintPipelineContract(contract, {
    actorOf: organId,
    rnrA: d => { const dom = map.rnr.domains.get(d); return dom ? (dom.A.length === 1 ? dom.A[0]! : dom.A.join('·') || '') : null; },
    actor: a => { const x = map.actors.get(a); return x ? { slaMin: x.slaMin, up: x.up ?? null } : null; },
    kpiRow: st => { const r = map.kpiTree.stages.find(k => k.stage === st); return r ? { kpi: r.kpi, owner: r.owner, measure: r.measure } : undefined; },
    agent: a => {
      const f = agents.get(a); const actor = map.actors.get(a);
      if (!f && !actor) return null;
      return { kpis: [...(f?.kpis ?? []), ...Object.keys(actor?.kpis ?? {})], policies: f?.policies ?? [], contractStages: f?.contractStages ?? [] };
    },
    decisionOwner: k => routing?.kinds.get(k)?.owner ?? null,
    slotsStage: st => {
      const s = slots[st] as Record<string, unknown> | undefined;
      if (!s || typeof s !== 'object') return null;
      const ck = s.ceiling_knob as { actor?: unknown; name?: unknown } | undefined;
      return { waitPerSlotUp: typeof s.wait_per_slot_up === 'number' ? s.wait_per_slot_up : NaN, ceilingKnob: ck && typeof ck.actor === 'string' && typeof ck.name === 'string' ? { actor: ck.actor.toUpperCase(), name: ck.name } : null };
    },
    opPhaseStaleAfterMin: stale,
  });
}

// ── COS: the stage capacity step (the calibrate thread · src/kit/op-phase/live.ts cosTick) ───────────────────────────────

export interface StageCapacityDeps {
  /** Test seam: the OP card mail (kit/op-phase CosTickDeps.mail). */
  readonly mail?: (m: import('../op-phase/live.js').OpMail) => number | null;
}

/** One pass: fold the board · decide · write the auto desired rows (by COS · stageCapacity) · one OP first-class card per stage diff.
 *  Returns the tick lines (never throws past a line). */
export function stageCapacityStep(stateRoot: string, now: Date, deps: StageCapacityDeps = {}): string[] {
  const lines: string[] = [];
  try {
    const c = loadPipelineContract();
    if (!c) return ['파이프라인 계약 없음 — 단계 상한 결정 건너뜀'];
    const t = now.getTime();
    const src = liveBoardSources(stateRoot, t);
    if (!src) return ['단계판 원천 못 읽음 — 상한 그대로'];
    const board = foldPipelineBoard(c, src);
    const op = require('../op-phase/live.js') as typeof import('../op-phase/live.js');
    const opk = require('../op-phase/index.js') as typeof import('../op-phase/index.js');
    const { policy, active, rows } = op.liveActive(stateRoot, t, { write: false });
    const defs = op.liveAgentDefs(policy);
    const plan = opk.signedResourcePlan(rows);
    const fresh = plan && t - Date.parse(plan.at) <= policy.resource.staleAfterMin * MS_PER_MINUTE ? plan : null;
    const decisions = decideStageCapacity(c, board, src, {
      baseOf: (actor, name) => { const base = defs.bases[actor]?.[name]; const sub = defs.subs.find(s => s.actor === actor); return typeof base !== 'number' ? null : sub ? (sub.knobs[name]?.[active.phase] ?? base) : base; },
      signedCapOf: (actor, name) => {
        if (!fresh) return null;
        const v = policy.resource.actors.includes(actor) ? fresh.plans[active.phase]?.[actor]?.[name] : fresh.simCaps?.[active.phase]?.[actor]?.[name];
        return typeof v === 'number' ? v : null;
      },
      lastDecidedAt: stage => { const d = [...rows].reverse().find(r => r.type === 'desired' && (r as { stageCapacity?: { stage?: string } }).stageCapacity?.stage === stage); return d ? Date.parse(d.at) : null; },
    });
    lines.push(`단계판 ${board.stages.map(s => `${s.id} ${s.derived.state}`).join(' · ')}${board.balanceBreaches.length ? ` · 균형 위반 ${board.balanceBreaches.join(',')}` : ''}`);
    for (const d of decisions) lines.push(applyStageDecision(stateRoot, d, now, deps));
  } catch (e) { lines.push(`단계 상한 단계 실패: ${(e instanceof Error ? e.message : String(e)).slice(0, 160)}`); }
  return lines;
}

function applyStageDecision(stateRoot: string, d: StageCapacityDecision, now: Date, deps: StageCapacityDeps): string {
  const op = require('../op-phase/live.js') as typeof import('../op-phase/live.js');
  const opk = require('../op-phase/index.js') as typeof import('../op-phase/index.js');
  if (d.route === 'owner') return `${d.stage} ${d.state} → ${d.owner} 몫(상한 고정) — ${d.why}`;
  if (d.route === 'op-cause') {
    const key = `pipeline-starvation:${d.stage}`;
    return op.opCard(
      stateRoot,
      {
        kind: 'info',
        of: `stage-starvation:${d.stage}`,
        key,
        sig: key,
        refs: [`pipeline:${d.stage}`],
        body: `[COS · Stage Starvation] ${d.stage} (${d.actor}) — ${d.why}\nAction: inspect upstream supply for ${d.stage} (${d.actor})`,
      },
      now,
      deps.mail ? { mail: deps.mail } : {},
    );
  }
  const { policy, active } = op.liveActive(stateRoot, now.getTime());
  const at = now.toISOString();
  if (d.route === 'auto') {
    const knobs: Record<string, Record<string, number>> = {};
    for (const [a, kv] of Object.entries(active.knobs)) knobs[a] = { ...kv };
    (knobs[d.actor] ??= {})[d.knob] = d.to;
    const row = { v: 1 as const, id: opk.rowId('desired', at, `sc${d.stage.slice(0, 3)}`), type: 'desired' as const, at, by: policy.calibrator,
      why: `파이프라인 ${d.stage} 상한 ${d.action === 'raise' ? '올림' : '되돌림'} — ${d.why}`.slice(0, 600), phase: active.phase, targets: active.targets, budgets: active.budgets,
      until: active.until, expiresAt: active.until, knobs, decision: 'approved' as const, calibration: `stage-capacity:${d.stage}`,
      stageCapacity: { stage: d.stage, actor: d.actor, knob: d.knob, from: d.from, to: d.to, action: d.action } };
    op.appendRow(stateRoot, row);
    return `단계 상한 자동 ${d.stage} ${d.actor}.${d.knob} ${d.from}→${d.to} (${row.id}) — ${d.why}`;
  }
  const key = `pipeline-capacity:${d.stage}:${d.actor}.${d.knob}:${d.to}`;
  return op.opCard(stateRoot, { kind: 'decision', of: `stage-capacity:${d.stage}`, key, sig: key, refs: [`pipeline:${d.stage}`],
    body: `🔴 [OP 일급 결정 · COS 파이프라인 용량] ${d.stage} 상한 ${d.actor}.${d.knob} ${d.from}→${d.to}${d.needSlots !== undefined ? ` (레인 필요 슬롯 +${d.needSlots})` : ''} — 서명 상한 ${d.cap ?? '없음'} 밖\n왜: ${d.why}\n결정: 국면 올리기(eln phase set ACCEL …) 또는 수호자 자원 계획 상향 · 그대로 두기 = 아무것도 안 함(대기 유지 · 유실 0)\n근거: graphs/contracts/pipeline.yaml balance · eln phase capacity` },
    now, deps.mail ? { mail: deps.mail } : {});
}
