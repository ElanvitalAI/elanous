// PIPELINE COUNCIL (COS-PIPELINE-COUNCIL · 0.4.12 P0 · 대표 12-10 21:1x) — the pure fold of COS's hourly pipeline meeting.
// Q: the whole-pipeline check a Claude OP subagent did by hand on 12-10 — as one COS meeting an hour, with the numbers and signals in
//    YAML only (graphs/policies/pipeline-council.yaml)?
// A: readings (per declared source) → signal verdicts → the stage table (red · green · unmeasured) → the front-most red stage →
//    one Rx to its rnr owner · next meeting: re-measure the open Rx → verified · improving (hold) · not down → ladder owner → COS → OP.
// 세 얼굴: 관측 = minutes.jsonl (one row per meeting · the whole table) ⊕ last-tick.json · 판단 근거 = the policy signals ⊕ rnr A ·
//   수복과 인계 = Rx rows (kit/elan-ledger rxRow shape) ⊕ the ladder mails ⊕ the OP first-class card ⊕ the COS stage-capacity door.
// No agent-specific supervisor: COS (graphs/loop-agents/steward-mail/agent.yaml) supervises the graph; this file has no I/O.

export const MINUTE = 60_000;

export type Bound = { at_least?: number; at_most?: number; below_path?: string };
export interface CountSpec {
  at?: string;
  where?: Record<string, string | number | boolean>;
  empty?: string[];
  older_than_min?: { field: string; min: number };
  window_min?: { field: string; min: number };
}
export interface Measure { source: string; path?: string; count?: CountSpec; pending?: { event: string; cleared_by: string[]; field?: string } }
export interface Condition { measure: Measure; red: Bound }
export interface Signal { id: string; stage: string; domain: string; all: Condition[]; action: string; capacity?: boolean }
export interface SourceSpec { kind: 'cli' | 'file' | 'last' | 'jsonl' | 'mtime'; argv?: string[]; path?: string }
export interface CouncilPolicy {
  meeting: { every_min: number; due_min: number; improve_ratio: number; hold_when_improving: number; autopsy_after_steps: number;
    unmeasured_notice_to: string; source_timeout_ms: number; tail_bytes: number };
  ladder: string[];
  stages: { id: string; label: string }[];
  sources: Record<string, SourceSpec>;
  signals: Signal[];
  doctor_stage_map: Record<string, string>;
}

/** One source read: a JSON value (cli · file · last), tail rows (jsonl) or an age in minutes (mtime) · ok false = unreadable. */
export interface Reading { ok: boolean; value?: unknown; rows?: Record<string, unknown>[]; ageMin?: number; error?: string }
export type Readings = Record<string, Reading>;

export interface SignalVerdict {
  id: string; stage: string; domain: string;
  /** true = every condition red · false = some condition green · null = a condition unmeasured (and none green) */
  red: boolean | null;
  values: (number | null)[];
  /** how far into red the first condition is (≥ 0 when red) — the «did it go down» yardstick */
  depth: number | null;
}
export interface StageRow { id: string; label: string; state: 'red' | 'green' | 'unmeasured' | 'none'; owner: string | null; red: string[]; unmeasured: string[] }

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** Parse the policy · every malformed field is named (a malformed policy is refused, never defaulted). */
export function parseCouncilPolicy(doc: unknown, rnrDomains?: ReadonlySet<string>): { policy: CouncilPolicy | null; errors: string[] } {
  const errors: string[] = [];
  if (!isObj(doc) || doc.schema !== 'pipeline-council@1') return { policy: null, errors: ['schema must be pipeline-council@1'] };
  const m = isObj(doc.meeting) ? doc.meeting : {};
  for (const k of ['every_min', 'due_min', 'improve_ratio', 'hold_when_improving', 'autopsy_after_steps', 'source_timeout_ms', 'tail_bytes'])
    if (typeof m[k] !== 'number' || !Number.isFinite(m[k] as number) || (m[k] as number) < 0) errors.push(`meeting.${k} must be a number ≥ 0`);
  const ladder = Array.isArray(doc.ladder) ? doc.ladder.map(String) : [];
  if (ladder[0] !== 'owner' || ladder.length < 2) errors.push('ladder must start with owner and name at least one more holder');
  const stages = Array.isArray(doc.stages) ? doc.stages as { id: string; label: string }[] : [];
  if (!stages.length) errors.push('stages: at least one');
  const stageIds = new Set(stages.map(s => s.id));
  const sources = isObj(doc.sources) ? doc.sources as Record<string, SourceSpec> : {};
  for (const [id, s] of Object.entries(sources)) {
    if (!['cli', 'file', 'last', 'jsonl', 'mtime'].includes(s?.kind)) errors.push(`source ${id}: kind`);
    if (s?.kind === 'cli' ? !Array.isArray(s.argv) || !s.argv.length : typeof s?.path !== 'string') errors.push(`source ${id}: ${s?.kind === 'cli' ? 'argv' : 'path'}`);
  }
  const signals = Array.isArray(doc.signals) ? doc.signals as Signal[] : [];
  const seen = new Set<string>();
  for (const s of signals) {
    if (!s?.id || seen.has(s.id)) errors.push(`signal ${s?.id}: id missing or repeated`);
    seen.add(s?.id);
    if (!stageIds.has(s?.stage)) errors.push(`signal ${s?.id}: stage ${s?.stage} not declared`);
    if (!s?.domain || (rnrDomains && !rnrDomains.has(s.domain))) errors.push(`signal ${s?.id}: domain ${s?.domain} is not a liaison-map rnr domain`);
    if (!Array.isArray(s?.all) || !s.all.length) errors.push(`signal ${s?.id}: all needs a condition`);
    for (const c of s?.all ?? []) {
      if (!c?.measure?.source || !sources[c.measure.source]) errors.push(`signal ${s.id}: source ${c?.measure?.source} not declared`);
      const b = c?.red ?? {};
      if ([b.at_least, b.at_most, b.below_path].filter(v => v !== undefined).length !== 1) errors.push(`signal ${s.id}: red needs exactly one of at_least · at_most · below_path`);
    }
    if (!s?.action) errors.push(`signal ${s?.id}: action`);
  }
  const map = isObj(doc.doctor_stage_map) ? doc.doctor_stage_map as Record<string, string> : {};
  for (const [k, v] of Object.entries(map)) if (!stageIds.has(v)) errors.push(`doctor_stage_map.${k}: ${v} not a stage`);
  if (errors.length) return { policy: null, errors };
  return { policy: { meeting: m as CouncilPolicy['meeting'], ladder, stages, sources, signals, doctor_stage_map: map }, errors };
}

/** Dotted path · `name[k=v]` picks the first array row whose k equals v. */
export function pick(value: unknown, path: string): unknown {
  let cur: unknown = value;
  for (const part of path.split('.')) {
    const m = /^([^[]*)(?:\[([^=\]]+)=([^\]]*)\])?$/u.exec(part);
    if (!m) return undefined;
    if (m[1]) cur = isObj(cur) ? cur[m[1]] : undefined;
    if (m[2] !== undefined) cur = Array.isArray(cur) ? cur.find(row => isObj(row) && String(row[m[2]!]) === m[3]) : undefined;
    if (cur === undefined || cur === null) return cur;
  }
  return cur;
}

/** A value as a number: a number · an array's length · an object's key count · a boolean 1/0 · anything else null. */
export function asNumber(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (Array.isArray(v)) return v.length;
  if (isObj(v)) return Object.keys(v).length;
  return null;
}

const ageMinOf = (row: Record<string, unknown>, field: string, now: number): number | null => {
  const t = Date.parse(String(row[field] ?? ''));
  return Number.isFinite(t) ? (now - t) / MINUTE : null;
};

export function measure(m: Measure, readings: Readings, now: number): number | null {
  const r = readings[m.source];
  if (!r?.ok) return null;
  if (r.ageMin !== undefined && !m.path && !m.count && !m.pending) return r.ageMin;
  if (m.pending) {
    const rows = r.rows ?? [];
    const field = m.pending.field ?? 'event';
    for (let i = rows.length - 1; i >= 0; i--) {
      const ev = rows[i]![field];
      if (m.pending.cleared_by.includes(String(ev))) return 0;
      if (ev === m.pending.event) return ageMinOf(rows[i]!, 'at', now) ?? null;
    }
    return 0;
  }
  if (m.count) {
    const c = m.count;
    const base = c.at ? pick(r.value, c.at) : r.rows ?? r.value;
    const rows = Array.isArray(base) ? base.filter(isObj) : isObj(base) ? Object.values(base).filter(isObj) : null;
    if (!rows) return null;
    return rows.filter(row =>
      Object.entries(c.where ?? {}).every(([k, v]) => row[k] === v)
      && (c.empty ?? []).every(k => { const v = row[k]; return v === undefined || v === null || (Array.isArray(v) && v.length === 0); })
      && (!c.older_than_min || (ageMinOf(row, c.older_than_min.field, now) ?? -1) >= c.older_than_min.min)
      && (!c.window_min || ((a => a !== null && a >= 0 && a <= c.window_min!.min)(ageMinOf(row, c.window_min.field, now))))).length;
  }
  return m.path ? asNumber(pick(r.value, m.path)) : null;
}

/** Depth into red of one reading (≥ 0 red · < 0 green) · null = unmeasured. */
function depthOf(value: number | null, red: Bound, readings: Readings, source: string): number | null {
  if (value === null) return null;
  if (red.at_least !== undefined) return value - red.at_least;
  if (red.at_most !== undefined) return red.at_most - value;
  const r = readings[source];
  const bound = r?.ok && red.below_path ? asNumber(pick(r.value, red.below_path)) : null;
  return bound === null ? null : bound - value - Number.EPSILON;
}

export function evalSignal(s: Signal, readings: Readings, now: number): SignalVerdict {
  const values: (number | null)[] = [];
  const depths: (number | null)[] = [];
  for (const c of s.all) {
    const v = measure(c.measure, readings, now);
    values.push(v);
    depths.push(depthOf(v, c.red, readings, c.measure.source));
  }
  const red = depths.some(d => d !== null && d < 0) ? false : depths.some(d => d === null) ? null : true;
  return { id: s.id, stage: s.stage, domain: s.domain, red, values, depth: depths[0] ?? null };
}

/** The table: every declared stage in order · owner = the rnr A of its first signal's domain. */
export function foldTable(p: CouncilPolicy, verdicts: readonly SignalVerdict[], owners: Readonly<Record<string, string>>): StageRow[] {
  return p.stages.map(st => {
    const vs = verdicts.filter(v => v.stage === st.id);
    const red = vs.filter(v => v.red === true).map(v => v.id);
    const unmeasured = vs.filter(v => v.red === null).map(v => v.id);
    const domain = (red.length ? vs.find(v => v.red === true) : vs[0])?.domain;
    return { id: st.id, label: st.label, owner: domain ? owners[domain] ?? null : null, red, unmeasured,
      state: !vs.length ? 'none' : red.length ? 'red' : unmeasured.length === vs.length ? 'unmeasured' : 'green' };
  });
}

/** The front-most red stage and its red signals in declared order (the first = the default cause). */
export function frontRed(table: readonly StageRow[]): StageRow | null {
  return table.find(row => row.state === 'red') ?? null;
}

export interface CouncilRx {
  id: string; stage: string; signal: string; domain: string; owner: string; action: string;
  step: number; holder: string; holds: number; opened: string; due: string; depth0: number | null; depthLast: number | null;
  status: 'open' | 'verified'; autopsied?: boolean; history: { at: string; event: string; to?: string; depth?: number | null }[];
}
export interface CouncilState { rx: CouncilRx[]; notices: Record<string, string> }

export interface LadderAction { kind: 'mail' | 'op-card'; to: string; rx: string; body: string; key: string }

/** Re-measure every open Rx that is due: green → verified · closed its gap by improve_ratio (and holds left) → hold · else step up. */
export function reviewRx(state: CouncilState, p: CouncilPolicy, verdicts: readonly SignalVerdict[], now: number): { state: CouncilState; actions: LadderAction[]; autopsy: string[] } {
  const actions: LadderAction[] = [];
  const autopsy: string[] = [];
  const at = new Date(now).toISOString();
  const rx = state.rx.map(r => {
    if (r.status !== 'open' || Date.parse(r.due) > now) return r;
    const v = verdicts.find(x => x.id === r.signal);
    const next: CouncilRx = { ...r, history: [...r.history], depthLast: v?.depth ?? r.depthLast };
    if (v?.red === false) {
      next.status = 'verified';
      next.history.push({ at, event: 'verified', depth: v.depth });
      return next;
    }
    if (v?.red === null || !v) {
      next.history.push({ at, event: 'unmeasured' });
      next.due = new Date(now + p.meeting.due_min * MINUTE).toISOString();
      return next;
    }
    const base = r.depthLast ?? r.depth0;
    const improved = base !== null && v.depth !== null && base > 0 && (base - v.depth) / base >= p.meeting.improve_ratio;
    next.due = new Date(now + p.meeting.due_min * MINUTE).toISOString();
    if (improved && r.holds < p.meeting.hold_when_improving) {
      next.holds = r.holds + 1;
      next.history.push({ at, event: 'hold', depth: v.depth });
      return next;
    }
    const step = Math.min(r.step + 1, p.ladder.length - 1);
    const holder = p.ladder[step] === 'owner' ? r.owner : p.ladder[step]!;
    if (step !== r.step) {
      next.step = step; next.holder = holder; next.holds = 0;
      next.history.push({ at, event: 'step', to: holder, depth: v.depth });
      const body = `[COS 파이프라인 회의 · 상향 ${step}/${p.ladder.length - 1}] ${r.stage} 단계 ${r.signal} 가 처방 뒤에도 줄지 않았다 (깊이 ${base ?? '?'} → ${v.depth ?? '?'})\n주인 ${r.owner} · 처방 ${r.action}\n기한 ${next.due} · 검증 ${r.signal} 빨강 해소`;
      actions.push({ kind: holder === 'OP' ? 'op-card' : 'mail', to: holder, rx: r.id, body, key: `council:step:${r.id}:${step}` });
    } else {
      next.history.push({ at, event: 'stay', to: holder, depth: v.depth });
    }
    if (next.step >= p.meeting.autopsy_after_steps && !r.autopsied) { next.autopsied = true; autopsy.push(r.id); }
    return next;
  });
  return { state: { ...state, rx }, actions, autopsy };
}

/** Open one Rx for the chosen red signal of the front-most red stage — unless one is open for that stage (the council's own, or
 *  the doctor's episode on the mapped stage: fold, no second prescription). */
export function prescribe(state: CouncilState, p: CouncilPolicy, stage: StageRow, signalId: string, verdicts: readonly SignalVerdict[],
  doctorOpenStages: readonly string[], now: number): { state: CouncilState; opened: CouncilRx | null; folded: string | null } {
  const own = state.rx.find(r => r.status === 'open' && r.stage === stage.id);
  if (own) return { state, opened: null, folded: `council:${own.id}` };
  const doctorStage = doctorOpenStages.map(s => p.doctor_stage_map[s] ?? s).find(s => s === stage.id);
  if (doctorStage) return { state, opened: null, folded: `doctor:${doctorStage}` };
  const sig = p.signals.find(s => s.id === signalId);
  const v = verdicts.find(x => x.id === signalId);
  if (!sig || !stage.owner) return { state, opened: null, folded: null };
  const at = new Date(now).toISOString();
  const rx: CouncilRx = { id: `${sig.id}@${at}`, stage: stage.id, signal: sig.id, domain: sig.domain, owner: stage.owner, action: sig.action,
    step: 0, holder: stage.owner, holds: 0, opened: at, due: new Date(now + p.meeting.due_min * MINUTE).toISOString(),
    depth0: v?.depth ?? null, depthLast: v?.depth ?? null, status: 'open', history: [{ at, event: 'open', to: stage.owner, depth: v?.depth ?? null }] };
  return { state: { ...state, rx: [...state.rx, rx] }, opened: rx, folded: null };
}

/** The minutes line (one per meeting) — the table in stage order. */
export function minutesLine(table: readonly StageRow[]): string {
  const mark = { red: '🔴', green: '🟢', unmeasured: '⚪', none: '·' } as const;
  return table.map(r => `${mark[r.state]}${r.label}${r.red.length ? `(${r.red.join(',')}→${r.owner ?? '?'})` : ''}`).join(' → ');
}
