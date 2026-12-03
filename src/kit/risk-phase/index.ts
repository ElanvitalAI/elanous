// RISK-PHASE-PROTOCOL (0.4.4 P0 · CEO 12-02 21:5x «특정 속도 이하로 줄어들면 … 드라이런 … 현재 상황 보고 요청 … 전체 취합 … 연방 전체
// 스냅샷 … 진단을 한 번에 … 서브 조율자들에게 보고를 한 번에»). Policy = graphs/policies/risk-phase.yaml · graph = graphs/triggers/risk-phase.yaml
// (supervisor loop:steward-mail = COS · A) · live IO = ./live.ts · CLI = `eln risk …` (src/cli/risk-phase-cli.ts).
//
// S: the speed fell (green 1/10 · land 5/20 per hour) and the facts sat in eight commands, the coordinators were never asked together and
//    nobody replayed the pipeline as configured. C: OP got slices, not a diagnosis. Q: one pass from «speed dropped» to «one card: the
//    binding bottleneck · its owner · its knob · the refs»? A: this pure kit — the phase opens on the KPI-drop incident (the incident kit ·
//    the drop rule is that detector's), takes ONE snapshot (sources = YAML), fans ONE report request out (deadline · no re-ask in the same
//    phase), submits ONE observe-only dry-run (GATE-DESK job · skipped in the release window), and writes ONE diagnosis ⊕ OP decision card.
//    Recovery (N samples at target in a row) or the incident resolving closes it.
// 세 얼굴: 관측 = the ledger rows ⊕ the phase folder (snapshot · diagnosis json+md) · `eln risk status` · 판단 근거 = risk-phase.yaml ⊕ the
//    snapshot fields the card cites · 수복과 인계 = OP decision card (deadline = report.deadline_min) · silent coordinators marked 무응답.
//
// Pure: no fs, no clock, no process — every effect is a port (RiskPorts). LLM 0.

export const RISK_SCHEMA = 'risk-phase@1';
const MIN = 60_000; // not-policy: one minute in ms (unit conversion)

// ── policy ──────────────────────────────────────────────────────────────────────────────────────────────────────────────

export type Cmp = 'eq' | 'gt' | 'lt' | 'ge' | 'le';
export interface Check { readonly path: string; readonly cmp: Cmp; readonly value: number }
export interface DryrunStage { readonly id: string; readonly argv: readonly string[]; readonly timeoutSec: number; readonly blockedIf: Check }
export interface DistSpec { readonly lists: readonly string[]; readonly where: Readonly<Record<string, string | number | boolean>>; readonly by: string }
export interface SourceSpec { readonly id: string; readonly argv: readonly string[]; readonly timeoutSec: number; readonly fields: Readonly<Record<string, string>>; readonly dists: Readonly<Record<string, DistSpec>>; readonly raw: boolean }
export interface Ref { readonly source: string; readonly name: string }
export type Target = 'lands' | 'greens';
export interface Bottleneck { readonly id: string; readonly serves: Target; readonly stage: string; readonly owner: string; readonly knob: string; readonly dist: Ref | null; readonly key: string | null; readonly field: Ref | null; readonly of: Ref | null }
export interface RiskPolicy {
  readonly schema: string; readonly owner: string; readonly decider: string; readonly dryrunBy: string;
  readonly open: { readonly incidentKey: string };
  readonly close: { readonly recoverConsecutive: number; readonly recoverRatio: number; readonly sampleGapMin: number };
  readonly report: { readonly deadlineMin: number; readonly respondents: readonly string[]; readonly form: readonly string[]; readonly voteWeight: number };
  readonly dryrun: { readonly jobKind: string; readonly skipPulsePhases: readonly string[]; readonly waitMaxMin: number; readonly weight: number; readonly stages: readonly DryrunStage[] };
  readonly sources: readonly SourceSpec[];
  readonly bottlenecks: readonly Bottleneck[];
}

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {});
const ADDR_RE = /^[A-Z][A-Z0-9-]{1,31}$/u;
const ID_RE = /^[a-z][a-z0-9_-]{0,47}$/u;
const CMPS: readonly Cmp[] = ['eq', 'gt', 'lt', 'ge', 'le'];
/** A bare incident key (the detector's own constant · e.g. kit/kpi-drop KPI_DROP_KEY) — never a prefix with a trailing colon. */
const INCIDENT_KEY_RE = /^[a-z][a-z0-9-]*(?::[a-z0-9][a-z0-9-]*)*$/u;

/** RISK-PHASE-KEY (대표 12-03 17:3x «왜 동작이 안 되나요»): the listener hears the detector's key itself ⊕ its sub-keys (`kpi-drop` ·
 *  `kpi-drop:greens`) — the 12-02 prefix `kpi-drop:` never matched the real key `kpi-drop`, so no phase ever opened. */
export const listensTo = (incidentKey: string, listen: string): boolean => incidentKey === listen || incidentKey.startsWith(`${listen}:`);

/** Parse risk-phase.yaml · a missing / invalid value throws (no invented number). */
export function parseRiskPolicy(doc: unknown): RiskPolicy {
  const d = obj(doc);
  const bad = (k: string): never => { throw new Error(`risk-phase policy: invalid ${k}`); };
  const num = (o: Record<string, unknown>, k: string, at: string, min = 0): number => { const v = o[k]; return typeof v === 'number' && Number.isFinite(v) && v >= min ? v : bad(`${at}.${k}`); };
  const addr = (v: unknown, at: string): string => (typeof v === 'string' && ADDR_RE.test(v) ? v : bad(at));
  const str = (v: unknown, at: string): string => (typeof v === 'string' && v.length > 0 ? v : bad(at));
  const argv = (v: unknown, at: string): string[] => (Array.isArray(v) && v.length > 0 && v.every(a => typeof a === 'string' && a.length > 0) ? v as string[] : bad(at));
  const ref = (v: unknown, at: string): Ref => { const s = str(v, at); const i = s.indexOf('.'); return i > 0 && i < s.length - 1 ? { source: s.slice(0, i), name: s.slice(i + 1) } : bad(at); };
  if (d.schema !== RISK_SCHEMA) bad(`schema (want ${RISK_SCHEMA})`);
  const open = obj(d.open); const close = obj(d.close); const report = obj(d.report); const dr = obj(d.dryrun); const snap = obj(d.snapshot);
  const respondents = Array.isArray(report.respondents) && report.respondents.length ? report.respondents.map((r, i) => addr(r, `report.respondents[${i}]`)) : bad('report.respondents');
  const form = Array.isArray(report.form) && report.form.length ? report.form.map((f, i) => str(f, `report.form[${i}]`)) : bad('report.form');
  const stages: DryrunStage[] = (Array.isArray(dr.stages) ? dr.stages : bad('dryrun.stages')).map((raw, i) => {
    const s = obj(raw); const at = `dryrun.stages[${i}]`; const b = obj(s.blocked_if);
    const cmp = CMPS.includes(b.cmp as Cmp) ? b.cmp as Cmp : bad(`${at}.blocked_if.cmp`);
    return { id: typeof s.id === 'string' && ID_RE.test(s.id) ? s.id : bad(`${at}.id`), argv: argv(s.argv, `${at}.argv`), timeoutSec: num(s, 'timeout_sec', at, 1),
      blockedIf: { path: str(b.path, `${at}.blocked_if.path`), cmp, value: num(b, 'value', `${at}.blocked_if`, -Infinity) } };
  });
  const sources: SourceSpec[] = Object.entries(obj(snap.sources)).map(([id, raw]) => {
    const s = obj(raw); const at = `snapshot.sources.${id}`;
    if (!ID_RE.test(id)) bad(`${at} (id)`);
    const fields: Record<string, string> = {};
    for (const [k, v] of Object.entries(obj(s.fields))) fields[k] = str(v, `${at}.fields.${k}`);
    const dists: Record<string, DistSpec> = {};
    for (const [k, v] of Object.entries(obj(s.dists))) {
      const x = obj(v); const where: Record<string, string | number | boolean> = {};
      for (const [wk, wv] of Object.entries(obj(x.where))) where[wk] = typeof wv === 'string' || typeof wv === 'number' || typeof wv === 'boolean' ? wv : bad(`${at}.dists.${k}.where.${wk}`);
      dists[k] = { lists: argv(x.lists, `${at}.dists.${k}.lists`), where, by: str(x.by, `${at}.dists.${k}.by`) };
    }
    return { id, argv: argv(s.argv, `${at}.argv`), timeoutSec: num(s, 'timeout_sec', at, 1), fields, dists, raw: s.raw === true };
  });
  if (!sources.length) bad('snapshot.sources');
  const bottlenecks: Bottleneck[] = Object.entries(obj(d.bottlenecks)).map(([id, raw]) => {
    const b = obj(raw); const at = `bottlenecks.${id}`;
    if (!/^[a-z][a-z0-9-]{1,47}$/u.test(id)) bad(`${at} (id)`);
    const serves = b.serves === 'lands' || b.serves === 'greens' ? b.serves : bad(`${at}.serves`);
    const dist = b.dist === undefined ? null : ref(b.dist, `${at}.dist`);
    const field = b.field === undefined ? null : ref(b.field, `${at}.field`);
    if ((dist === null) === (field === null)) bad(`${at} (exactly one of dist · field)`);
    return { id, serves, stage: str(b.stage, `${at}.stage`), owner: addr(b.owner, `${at}.owner`), knob: str(b.knob, `${at}.knob`), dist,
      key: dist ? str(b.key, `${at}.key`) : null, field, of: field ? ref(b.of, `${at}.of`) : null };
  });
  return {
    schema: RISK_SCHEMA, owner: addr(d.owner, 'owner'), decider: addr(d.decider, 'decider'), dryrunBy: addr(d.dryrun_by, 'dryrun_by'),
    open: { incidentKey: typeof open.incident_key === 'string' && INCIDENT_KEY_RE.test(open.incident_key) ? open.incident_key : bad('open.incident_key (a bare incident key — no trailing colon)') },
    close: { recoverConsecutive: num(close, 'recover_consecutive', 'close', 1), recoverRatio: num(close, 'recover_ratio', 'close'), sampleGapMin: num(close, 'sample_gap_min', 'close') },
    report: { deadlineMin: num(report, 'deadline_min', 'report', 1), respondents, form, voteWeight: num(report, 'vote_weight', 'report') },
    dryrun: { jobKind: str(dr.job_kind, 'dryrun.job_kind'), skipPulsePhases: Array.isArray(dr.skip_pulse_phases) ? dr.skip_pulse_phases.map((p, i) => str(p, `dryrun.skip_pulse_phases[${i}]`)) : bad('dryrun.skip_pulse_phases'),
      waitMaxMin: num(dr, 'wait_max_min', 'dryrun', 1), weight: num(dr, 'weight', 'dryrun'), stages },
    sources, bottlenecks,
  };
}

// ── snapshot extraction (structured fields only — no text matching) ──────────────────────────────────────────────────────

/** A dotted path into JSON · '.' = the root. */
export function getPath(doc: unknown, path: string): unknown {
  if (path === '.') return doc;
  let cur: unknown = doc;
  for (const part of path.split('.')) { if (cur === null || typeof cur !== 'object') return undefined; cur = (cur as Record<string, unknown>)[part]; }
  return cur;
}
export type Scalar = number | string | boolean | null;
const scalarOf = (v: unknown): Scalar => (Array.isArray(v) ? v.length : typeof v === 'number' || typeof v === 'string' || typeof v === 'boolean' ? v : null);

export interface SourceResult { readonly ok: boolean; readonly error: string | null; readonly fields: Readonly<Record<string, Scalar>>; readonly dists: Readonly<Record<string, Readonly<Record<string, number>>>>; readonly raw: string | null }
export interface Snapshot { readonly schema: string; readonly at: string; readonly phase: string; readonly sources: Readonly<Record<string, SourceResult>> }

/** The last JSON value printed (a whole-document JSON, else the last line that parses). */
export function lastJson(out: string): unknown {
  const t = out.trim();
  if (!t) return undefined;
  try { return JSON.parse(t); } catch { /* lines */ }
  for (const line of t.split('\n').reverse()) { try { return JSON.parse(line); } catch { /* next */ } }
  return undefined;
}

export function extractSource(spec: SourceSpec, run: { ok: boolean; out: string; error?: string | null }): SourceResult {
  if (!run.ok) return { ok: false, error: run.error ?? 'failed', fields: {}, dists: {}, raw: null };
  if (spec.raw) return { ok: true, error: null, fields: {}, dists: {}, raw: run.out.trim().split('\n')[0]?.slice(0, 400) ?? '' };
  const doc = lastJson(run.out);
  if (doc === undefined) return { ok: false, error: 'no JSON in output', fields: {}, dists: {}, raw: null };
  const fields: Record<string, Scalar> = {};
  for (const [k, p] of Object.entries(spec.fields)) fields[k] = scalarOf(getPath(doc, p));
  const dists: Record<string, Record<string, number>> = {};
  for (const [k, ds] of Object.entries(spec.dists)) {
    const out: Record<string, number> = {};
    for (const lp of ds.lists) {
      const list = getPath(doc, lp);
      if (!Array.isArray(list)) continue;
      for (const item of list) {
        const it = obj(item);
        if (!Object.entries(ds.where).every(([wk, wv]) => it[wk] === wv)) continue;
        const v = getPath(it, ds.by);
        const key = typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' ? String(v) : '(없음)';
        out[key] = (out[key] ?? 0) + 1;
      }
    }
    dists[k] = out;
  }
  return { ok: true, error: null, fields, dists, raw: null };
}

const distTotal = (d: Readonly<Record<string, number>> | undefined): number => Object.values(d ?? {}).reduce((a, b) => a + b, 0);
const sortedDist = (d: Readonly<Record<string, number>>): Array<[string, number]> => Object.entries(d).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
export const numField = (snap: Snapshot, r: Ref): number | null => { const v = snap.sources[r.source]?.fields[r.name]; return typeof v === 'number' && Number.isFinite(v) ? v : null; };
export const distOf = (snap: Snapshot, r: Ref): Readonly<Record<string, number>> | undefined => snap.sources[r.source]?.dists[r.name];
/** The top entry of a distribution (the snapshot's «1위») · null = empty / unread. */
export function topOf(snap: Snapshot, r: Ref): { key: string; n: number; of: number } | null {
  const d = distOf(snap, r); if (!d) return null;
  const s = sortedDist(d); return s.length ? { key: s[0]![0], n: s[0]![1], of: distTotal(d) } : null;
}

export function renderSnapshotMd(snap: Snapshot): string {
  const lines = [`# 위험 국면 연방 스냅샷 · ${snap.phase} · ${snap.at}`, ''];
  for (const [id, s] of Object.entries(snap.sources)) {
    if (!s.ok) { lines.push(`## ${id} — 못 읽음 (${s.error})`, ''); continue; }
    lines.push(`## ${id}`);
    if (s.raw !== null) lines.push(s.raw);
    const f = Object.entries(s.fields);
    if (f.length) lines.push(f.map(([k, v]) => `${k} ${v === null ? '—' : String(v)}`).join(' · '));
    for (const [k, d] of Object.entries(s.dists)) {
      const sd = sortedDist(d);
      lines.push(`${k} (${distTotal(d)}): ${sd.length ? sd.slice(0, 8).map(([key, n]) => `${key} ${n}`).join(' · ') : '없음'}`);
    }
    lines.push('');
  }
  return lines.join('\n');
}

// ── ledger (risk-phase@1 · append-only) ─────────────────────────────────────────────────────────────────────────────────

interface Base { readonly v: 1; readonly phase: string; readonly at: string; readonly by: string }
export interface OpenRow extends Base { readonly type: 'open'; readonly incident: string; readonly incidentAt: string; readonly why: string }
export interface SnapshotRow extends Base { readonly type: 'snapshot'; readonly json: string; readonly md: string; readonly pulsePhase: string | null; readonly unread: readonly string[] }
export interface RequestedRow extends Base { readonly type: 'requested'; readonly deadlineAt: string; readonly mails: Readonly<Record<string, number | null>> }
export interface ReportRow extends Base { readonly type: 'report'; readonly from: string; readonly kpi: string; readonly blocked: string; readonly decision: string; readonly via: 'cli' | 'mail'; readonly mailId?: number }
export interface DryrunRow extends Base { readonly type: 'dryrun'; readonly state: 'submitted' | 'skipped' | 'done' | 'failed'; readonly key: string | null; readonly why: string; readonly result?: DryrunResult }
export interface DiagnosisRow extends Base { readonly type: 'diagnosis'; readonly json: string; readonly md: string; readonly top: string | null; readonly owner: string; readonly mailId: number | null; readonly deadlineAt: string }
export interface MergedRow extends Base { readonly type: 'merged'; readonly incident: string }
export interface CloseRow extends Base { readonly type: 'close'; readonly why: string; readonly mailId: number | null }
export type RiskRow = OpenRow | SnapshotRow | RequestedRow | ReportRow | DryrunRow | DiagnosisRow | MergedRow | CloseRow;

export interface PhaseState {
  readonly id: string; readonly open: OpenRow; snapshot: SnapshotRow | null; requested: RequestedRow | null; reports: Record<string, ReportRow>;
  dryrun: DryrunRow | null; diagnosis: DiagnosisRow | null; merged: string[]; closed: CloseRow | null;
}

export function foldPhases(rows: readonly RiskRow[]): { phases: PhaseState[]; active: PhaseState | null } {
  const by = new Map<string, PhaseState>();
  for (const r of rows) {
    if (r.type === 'open') { if (!by.has(r.phase)) by.set(r.phase, { id: r.phase, open: r, snapshot: null, requested: null, reports: {}, dryrun: null, diagnosis: null, merged: [], closed: null }); continue; }
    const p = by.get(r.phase); if (!p) continue;
    if (r.type === 'snapshot') p.snapshot ??= r;
    else if (r.type === 'requested') p.requested ??= r;
    else if (r.type === 'report') p.reports[r.from] ??= r;
    else if (r.type === 'dryrun') p.dryrun = r;
    else if (r.type === 'diagnosis') p.diagnosis ??= r;
    else if (r.type === 'merged') p.merged.push(r.incident);
    else if (r.type === 'close') p.closed ??= r;
  }
  const phases = [...by.values()];
  return { phases, active: phases.filter(p => !p.closed).at(-1) ?? null };
}

export const phaseIdOf = (at: string): string => `risk-${at.replace(/[-:]/gu, '').slice(0, 13)}`; // risk-20261202T2150

// ── recovery (close) ───────────────────────────────────────────────────────────────────────────────────────────────────

export interface Verdict { readonly at: string; readonly lands: number | null; readonly greens: number | null }
export interface Targets { readonly landsPerHour: number; readonly greensPerHour: number }

/** Samples at least sample_gap_min apart (oldest first) after `since`. */
export function samplesSince(verdicts: readonly Verdict[], sinceIso: string, gapMin: number): Verdict[] {
  const out: Verdict[] = [];
  for (const v of [...verdicts].sort((a, b) => a.at.localeCompare(b.at))) {
    if (v.at <= sinceIso) continue;
    const prev = out.at(-1);
    if (prev && Date.parse(v.at) - Date.parse(prev.at) < gapMin * MIN) continue;
    out.push(v);
  }
  return out;
}
export const atTarget = (v: Verdict, t: Targets, ratio: number): boolean =>
  v.lands !== null && v.greens !== null && v.lands >= t.landsPerHour * ratio && v.greens >= t.greensPerHour * ratio;

/** The recovery streak at the end of the samples after the phase opened. */
export function recoveryStreak(policy: RiskPolicy, verdicts: readonly Verdict[], openedAt: string, t: Targets): number {
  let n = 0;
  for (const v of samplesSince(verdicts, openedAt, policy.close.sampleGapMin)) n = atTarget(v, t, policy.close.recoverRatio) ? n + 1 : 0;
  return n;
}

// ── dry-run (observe-only replay) ───────────────────────────────────────────────────────────────────────────────────────

export interface StageResult { readonly id: string; readonly ok: boolean; readonly blocked: boolean | null; readonly value: Scalar; readonly error: string | null }
export interface DryrunResult { readonly stages: readonly StageResult[]; readonly refused: readonly string[]; readonly firstBlocked: string | null }

const cmpOk = (a: number, c: Cmp, b: number): boolean => (c === 'eq' ? a === b : c === 'gt' ? a > b : c === 'lt' ? a < b : c === 'ge' ? a >= b : a <= b);
export function judgeStage(stage: DryrunStage, run: { ok: boolean; out: string; error?: string | null }): StageResult {
  if (!run.ok) return { id: stage.id, ok: false, blocked: null, value: null, error: run.error ?? 'failed' };
  const doc = lastJson(run.out);
  if (doc === undefined) return { id: stage.id, ok: false, blocked: null, value: null, error: 'no JSON in output' };
  const v = scalarOf(getPath(doc, stage.blockedIf.path));
  if (typeof v !== 'number') return { id: stage.id, ok: true, blocked: null, value: v, error: `${stage.blockedIf.path} not a number` };
  return { id: stage.id, ok: true, blocked: cmpOk(v, stage.blockedIf.cmp, stage.blockedIf.value), value: v, error: null };
}
export function dryrunResult(stages: readonly StageResult[], refused: readonly string[]): DryrunResult {
  return { stages, refused, firstBlocked: stages.find(s => s.blocked === true)?.id ?? null };
}

/** The observe-only guard: a PATH shim for git and gh that refuses every write to the shared remote (push · PR merge · merge API)
 *  and records the attempt (one line per refusal in $RISK_DRYRUN_REFUSED). Anything else runs the real binary. */
export function guardShim(tool: 'git' | 'gh', realPath: string): string {
  const deny = tool === 'git'
    ? 'for a in "$@"; do case "$a" in push) deny=1;; esac; done'
    : 'case "$1 $2" in "pr merge"|"pr ready") deny=1;; esac; for a in "$@"; do case "$a" in */merge|*/merges) deny=1;; esac; done';
  return ['#!/bin/sh', '# risk-phase observe-only guard (kit/risk-phase guardShim) — writes to the shared remote are refused here', 'deny=0', deny,
    `if [ "$deny" = 1 ]; then echo "${tool} $*" >> "\${RISK_DRYRUN_REFUSED:-/dev/null}"; echo "risk-phase dry-run: observe-only — ${tool} write refused" >&2; exit 97; fi`,
    `exec '${realPath.replaceAll("'", `'\\''`)}' "$@"`, ''].join('\n');
}

// ── reports ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

export type ReportState = '답함' | '무응답' | '대기';
export interface ReportLine { readonly from: string; readonly state: ReportState; readonly kpi: string; readonly blocked: string; readonly decision: string }
export function reportTable(policy: RiskPolicy, p: PhaseState, nowMs: number): ReportLine[] {
  const late = p.requested ? nowMs >= Date.parse(p.requested.deadlineAt) : false;
  return policy.report.respondents.map(from => {
    const r = p.reports[from];
    if (r) return { from, state: '답함', kpi: r.kpi, blocked: r.blocked, decision: r.decision };
    return { from, state: late ? '무응답' : '대기', kpi: '', blocked: '', decision: '' };
  });
}

/** Split a mail reply into the three form fields: line i → field i (the form's order) · fewer lines leave the rest empty. Positional,
 *  never keyword-matched. */
export function replyFields(body: string): { kpi: string; blocked: string; decision: string } {
  const lines = body.split('\n').map(l => l.trim()).filter(Boolean);
  return { kpi: lines[0] ?? '', blocked: lines[1] ?? '', decision: lines.slice(2).join(' · ') };
}

// ── diagnosis ───────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface Candidate { readonly id: string; readonly owner: string; readonly knob: string; readonly serves: Target; readonly share: number; readonly votes: number; readonly dryrun: boolean; readonly score: number; readonly ref: string }
export interface Diagnosis {
  readonly phase: string; readonly at: string; readonly binding: Target | null;
  readonly ratios: { readonly lands: number | null; readonly greens: number | null };
  readonly measured: { readonly lands: number | null; readonly greens: number | null; readonly targetLands: number | null; readonly targetGreens: number | null };
  readonly candidates: readonly Candidate[]; readonly top: Candidate | null;
  readonly fallback: { readonly binding: string | null; readonly lever: string | null } | null;
  readonly reports: readonly ReportLine[]; readonly unanswered: readonly string[];
  readonly dryrun: { readonly state: string; readonly firstBlocked: string | null; readonly refused: number };
  readonly refusalTop: { key: string; n: number; of: number } | null;
}

export function diagnose(policy: RiskPolicy, p: PhaseState, snap: Snapshot, nowMs: number): Diagnosis {
  const t = (name: string): number | null => { const s = snap.sources.throughput; const v = s?.fields[name]; return typeof v === 'number' ? v : null; };
  const lands = t('lands'); const greens = t('greens'); const tl = t('target_lands'); const tg = t('target_greens');
  const ratio = (a: number | null, b: number | null): number | null => (a !== null && b !== null && b > 0 ? a / b : null);
  const rl = ratio(lands, tl); const rg = ratio(greens, tg);
  const binding: Target | null = rl === null && rg === null ? null : rl === null ? 'greens' : rg === null ? 'lands' : rg < rl ? 'greens' : 'lands';
  const reports = reportTable(policy, p, nowMs);
  const votes = new Map<string, number>();
  for (const r of reports) if (r.state === '답함') { const id = r.blocked.trim(); if (policy.bottlenecks.some(b => b.id === id)) votes.set(id, (votes.get(id) ?? 0) + 1); }
  const dr = p.dryrun?.result ?? null;
  const blockedStages = new Set((dr?.stages ?? []).filter(s => s.blocked === true).map(s => s.id));
  const candidates: Candidate[] = policy.bottlenecks.map(b => {
    let share = 0; let ref = '';
    if (b.dist && b.key !== null) {
      const d = distOf(snap, b.dist); const tot = distTotal(d); const n = d?.[b.key] ?? 0;
      share = tot > 0 ? n / tot : 0; ref = `${b.dist.source}.${b.dist.name}[${b.key}] ${n}/${tot}`;
    } else if (b.field && b.of) {
      const n = numField(snap, b.field); const of = numField(snap, b.of);
      share = n !== null && of !== null && of > 0 ? Math.min(1, n / of) : 0; ref = `${b.field.source}.${b.field.name} ${n ?? '—'} / ${b.of.source}.${b.of.name} ${of ?? '—'}`;
    }
    const v = votes.get(b.id) ?? 0; const dry = blockedStages.has(b.stage);
    const score = share > 0 ? share + v * policy.report.voteWeight + (dry ? policy.dryrun.weight : 0) : v * policy.report.voteWeight;
    return { id: b.id, owner: b.owner, knob: b.knob, serves: b.serves, share, votes: v, dryrun: dry, score, ref };
  }).sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
  const pool = candidates.filter(c => (binding === null || c.serves === binding) && c.score > 0);
  const top = pool[0] ?? null;
  const tf = snap.sources.throughput?.fields;
  const fallback = top ? null : { binding: typeof tf?.binding === 'string' ? tf.binding : null, lever: typeof tf?.lever === 'string' ? tf.lever : null };
  const landRef = policy.bottlenecks.find(b => b.serves === 'lands' && b.dist)?.dist ?? null;
  return {
    phase: p.id, at: new Date(nowMs).toISOString(), binding, ratios: { lands: rl, greens: rg }, measured: { lands, greens, targetLands: tl, targetGreens: tg },
    candidates, top, fallback, reports, unanswered: reports.filter(r => r.state !== '답함').map(r => r.from),
    dryrun: { state: p.dryrun?.state ?? 'none', firstBlocked: dr?.firstBlocked ?? null, refused: dr?.refused.length ?? 0 },
    refusalTop: landRef ? topOf(snap, landRef) : null,
  };
}

const pct = (x: number | null): string => (x === null ? '—' : `${Math.round(x * 100)}%`);
export function renderDiagnosisMd(d: Diagnosis): string {
  const L = [`# 위험 국면 진단 · ${d.phase} · ${d.at}`, '',
    `착지 ${d.measured.lands ?? '—'}/${d.measured.targetLands ?? '—'} (${pct(d.ratios.lands)}) · 초록 ${d.measured.greens ?? '—'}/${d.measured.targetGreens ?? '—'} (${pct(d.ratios.greens)}) · 묶는 목표 ${d.binding ?? '—'}`,
    d.top ? `묶는 병목 1: ${d.top.id} · 주인 ${d.top.owner} · 손잡이 ${d.top.knob} · 근거 ${d.top.ref}` : `묶는 병목: 후보 없음 — 처리량 판정 ${d.fallback?.binding ?? '—'} · 손잡이 ${d.fallback?.lever ?? '—'}`,
    `착지 거절 1위: ${d.refusalTop ? `${d.refusalTop.key} ${d.refusalTop.n}/${d.refusalTop.of}` : '—'} · 드라이런 ${d.dryrun.state}${d.dryrun.firstBlocked ? ` (막힘 ${d.dryrun.firstBlocked})` : ''} · 원격 쓰기 거부 ${d.dryrun.refused}`,
    '', '| 후보 | 주인 | 몫 | 표 | 드라이런 | 점수 | 근거 |', '|---|---|---|---|---|---|---|'];
  for (const c of d.candidates) L.push(`| ${c.id} | ${c.owner} | ${pct(c.share)} | ${c.votes} | ${c.dryrun ? '막힘' : '-'} | ${c.score.toFixed(2)} | ${c.ref || '-'} |`);
  L.push('', '| 자리 | 상태 | 내 KPI | 막힌 것 | 필요한 결정 |', '|---|---|---|---|---|');
  for (const r of d.reports) L.push(`| ${r.from} | ${r.state} | ${r.kpi || '-'} | ${r.blocked || '-'} | ${r.decision || '-'} |`);
  return L.join('\n');
}

// ── the tick ────────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface IncidentView { readonly key: string; readonly state: string; readonly detectedAt: string }
export interface JobView { readonly status: string; readonly result: DryrunResult | null; readonly why: string | null }
export interface OutMail { readonly key: string; readonly to: string; readonly body: string; readonly decision: boolean; readonly deadlineAt: string | null; readonly refs: readonly string[] }
export interface RiskPorts {
  readonly policy: RiskPolicy;
  rows(): RiskRow[];
  append(row: RiskRow): void;
  incidents(): IncidentView[];
  verdicts(): Verdict[];
  targets(): Targets;
  runSource(src: SourceSpec): { ok: boolean; out: string; error?: string | null };
  /** Writes a phase file, returns its path. */
  write(phase: string, name: string, text: string): string;
  mail(m: OutMail): number | null;
  /** Replies to the request mails (id → replies) — `from` is the replying seat. */
  replies(mailIds: readonly number[]): Array<{ from: string; body: string; mailId: number; at: string }>;
  submitDryrun(params: Readonly<Record<string, string>>): { key: string } | { error: string };
  readJob(key: string): JobView | null;
  /** Re-read the phase's saved snapshot (a later tick than the one that took it). */
  snapshotOf(p: PhaseState): Snapshot | null;
}
export interface TickOut { readonly lines: string[]; readonly active: string | null }

const TERMINAL_JOB = new Set(['done', 'failed', 'lost', 'cancelled']);
const isOpenIncident = (i: IncidentView): boolean => i.state !== 'resolved';

export function riskTick(io: RiskPorts, now: Date): TickOut {
  const pol = io.policy; const at = now.toISOString(); const nowMs = now.getTime(); const lines: string[] = [];
  const add = (r: RiskRow): void => { io.append(r); };
  const rows = io.rows();
  let { active, phases } = foldPhases(rows);
  const drops = io.incidents().filter(i => listensTo(i.key, pol.open.incidentKey));
  const used = new Set(phases.flatMap(p => [`${p.open.incident}@${p.open.incidentAt}`, ...p.merged]));
  // ① open — a KPI-drop incident (new episode) opens one phase · while one is open, another drop merges into it (no second pass)
  if (!active) {
    const fresh = drops.find(i => isOpenIncident(i) && !used.has(`${i.key}@${i.detectedAt}`));
    if (!fresh) return { lines: ['위험 국면 없음'], active: null };
    const id = phaseIdOf(at);
    add({ v: 1, type: 'open', phase: id, at, by: pol.owner, incident: fresh.key, incidentAt: fresh.detectedAt, why: `KPI 하락 사건 ${fresh.key} (${fresh.detectedAt})` });
    lines.push(`위험 국면 열림 ${id} ← ${fresh.key}`);
    ({ active, phases } = foldPhases(io.rows()));
  } else {
    for (const i of drops) if (isOpenIncident(i) && !used.has(`${i.key}@${i.detectedAt}`)) { add({ v: 1, type: 'merged', phase: active.id, at, by: pol.owner, incident: `${i.key}@${i.detectedAt}` }); lines.push(`같은 국면에 병합 ${i.key}`); }
  }
  const p = active!;
  // ② close — recovery streak or the opening incident resolved
  const streak = recoveryStreak(pol, io.verdicts(), p.open.at, io.targets());
  const own = drops.find(i => i.key === p.open.incident && i.detectedAt === p.open.incidentAt);
  const why = streak >= pol.close.recoverConsecutive ? `회복 — ${streak}회 연속 목표 이상` : own && !isOpenIncident(own) ? `사건 ${own.key} 해소` : null;
  if (why) {
    const mailId = io.mail({ key: `risk-phase:${p.id}:close`, to: pol.decider, body: `[COS · 위험 국면 종료 · ${p.id}] ${why} · 진단 ${p.diagnosis ? p.diagnosis.md : '없음'}`, decision: false, deadlineAt: null, refs: [`risk-phase:${p.id}`] });
    add({ v: 1, type: 'close', phase: p.id, at, by: pol.owner, why, mailId });
    return { lines: [...lines, `위험 국면 닫힘 ${p.id} — ${why}`], active: null };
  }
  // ③ snapshot (once)
  let snap: Snapshot | null = null;
  if (!p.snapshot) {
    const sources: Record<string, SourceResult> = {};
    for (const s of pol.sources) { let r: { ok: boolean; out: string; error?: string | null }; try { r = io.runSource(s); } catch (e) { r = { ok: false, out: '', error: e instanceof Error ? e.message : String(e) }; } sources[s.id] = extractSource(s, r); }
    snap = { schema: RISK_SCHEMA, at, phase: p.id, sources };
    const json = io.write(p.id, 'snapshot.json', `${JSON.stringify(snap, null, 1)}\n`);
    const md = io.write(p.id, 'snapshot.md', `${renderSnapshotMd(snap)}\n`);
    const pv = sources.pulse?.fields.phase;
    const row: SnapshotRow = { v: 1, type: 'snapshot', phase: p.id, at, by: pol.owner, json, md, pulsePhase: typeof pv === 'string' ? pv : null, unread: Object.entries(sources).filter(([, s]) => !s.ok).map(([k]) => k) };
    add(row); p.snapshot = row;
    lines.push(`스냅샷 ${md}${row.unread.length ? ` · 못 읽음 ${row.unread.join(',')}` : ''}`);
  }
  // ④ one report request fan-out (once per phase · never re-asked)
  if (!p.requested) {
    const deadlineAt = new Date(nowMs + pol.report.deadlineMin * MIN).toISOString();
    const ids = pol.bottlenecks.map(b => b.id).join(' · ');
    const mails: Record<string, number | null> = {};
    for (const to of pol.report.respondents) {
      const body = `[COS · 위험 국면 상황 보고 요청 · ${p.id}] ${p.open.why} — ${pol.report.deadlineMin}분 안(${deadlineAt.slice(11, 16)}Z) 한 번만:\n` +
        `eln risk report ${p.id} --from ${to} --kpi "<내 KPI 한 줄>" --blocked "<막힌 것: 병목 id 또는 한 줄>" --decision "<필요한 결정 · 없으면 없음>"\n` +
        `(이 우편에 답장해도 됨: 세 줄 = 내 KPI / 막힌 것 / 필요한 결정) · 병목 id: ${ids} · 스냅샷 ${p.snapshot?.md ?? '-'}`;
      mails[to] = io.mail({ key: `risk-phase:${p.id}:report:${to}`, to, body, decision: true, deadlineAt, refs: [`risk-phase:${p.id}`] });
    }
    const row: RequestedRow = { v: 1, type: 'requested', phase: p.id, at, by: pol.owner, deadlineAt, mails };
    add(row); p.requested = row;
    lines.push(`보고 요청 ${pol.report.respondents.length}곳 · 마감 ${deadlineAt.slice(11, 16)}Z`);
  }
  // ⑤ mail replies → report rows (first answer per seat counts)
  const reqIds = Object.values(p.requested.mails).filter((x): x is number => typeof x === 'number');
  for (const r of reqIds.length ? io.replies(reqIds) : []) {
    if (p.reports[r.from] || !pol.report.respondents.includes(r.from)) continue;
    const f = replyFields(r.body);
    const row: ReportRow = { v: 1, type: 'report', phase: p.id, at, by: r.from, from: r.from, ...f, via: 'mail', mailId: r.mailId };
    add(row); p.reports[r.from] = row;
  }
  // ⑥ the dry-run (once · GATE-DESK job · skipped in the release window)
  if (!p.dryrun) {
    const pulse = p.snapshot.pulsePhase;
    const row: DryrunRow = pulse !== null && pol.dryrun.skipPulsePhases.includes(pulse)
      ? { v: 1, type: 'dryrun', phase: p.id, at, by: pol.owner, state: 'skipped', key: null, why: `발행 보호 — 국면 ${pulse}` }
      : (() => {
        const r = io.submitDryrun({ phase: p.id });
        return 'key' in r ? { v: 1 as const, type: 'dryrun' as const, phase: p.id, at, by: pol.owner, state: 'submitted' as const, key: r.key, why: `${pol.dryrun.jobKind} 의뢰` }
          : { v: 1 as const, type: 'dryrun' as const, phase: p.id, at, by: pol.owner, state: 'failed' as const, key: null, why: `의뢰 실패: ${r.error}` };
      })();
    add(row); p.dryrun = row; lines.push(`드라이런 ${row.state} — ${row.why}`);
  } else if (p.dryrun.state === 'submitted' && p.dryrun.key) {
    const j = io.readJob(p.dryrun.key);
    if (j && TERMINAL_JOB.has(j.status)) {
      const row: DryrunRow = j.status === 'done' && j.result
        ? { v: 1, type: 'dryrun', phase: p.id, at, by: pol.owner, state: 'done', key: p.dryrun.key, why: `막힘 ${j.result.firstBlocked ?? '없음'} · 원격 쓰기 거부 ${j.result.refused.length}`, result: j.result }
        : { v: 1, type: 'dryrun', phase: p.id, at, by: pol.owner, state: 'failed', key: p.dryrun.key, why: `job ${j.status}${j.why ? ` · ${j.why}` : ''}` };
      add(row); p.dryrun = row; lines.push(`드라이런 거둠 — ${row.why}`);
    }
  }
  // ⑦ the diagnosis ⊕ OP decision card (once) — when every coordinator answered or the deadline passed, and the dry-run is settled
  if (!p.diagnosis) {
    const allIn = pol.report.respondents.every(r => p.reports[r]);
    const late = nowMs >= Date.parse(p.requested.deadlineAt);
    const drSettled = p.dryrun.state !== 'submitted' || nowMs - Date.parse(p.dryrun.at) >= pol.dryrun.waitMaxMin * MIN;
    if ((allIn || late) && drSettled) {
      const s = snap ?? io.snapshotOf(p);
      if (!s) { lines.push('진단 보류 — 스냅샷 못 읽음'); return { lines, active: p.id }; }
      const d = diagnose(pol, p, s, nowMs);
      const md = renderDiagnosisMd(d);
      const json = io.write(p.id, 'diagnosis.json', `${JSON.stringify(d, null, 1)}\n`);
      const mdPath = io.write(p.id, 'diagnosis.md', `${md}\n`);
      const deadlineAt = new Date(nowMs + pol.report.deadlineMin * MIN).toISOString();
      const head = d.top ? `묶는 병목 ${d.top.id} · 주인 ${d.top.owner} · 손잡이 ${d.top.knob} · 근거 ${d.top.ref}` : `후보 없음 — 처리량 판정 ${d.fallback?.binding ?? '—'}`;
      const body = `[OP 일급 결정 · COS 위험 국면 진단 · ${p.id}] ${head}\n무응답 ${d.unanswered.length ? d.unanswered.join(',') : '없음'} · 드라이런 ${d.dryrun.state}${p.dryrun.state === 'submitted' ? '(미완)' : ''} · 진단 ${mdPath}\n결정: 주인에게 손잡이 지시 · 또는 다른 주인 · 기한 ${deadlineAt.slice(11, 16)}Z\n${md.slice(0, 1500)}`;
      const mailId = io.mail({ key: `risk-phase:${p.id}:decide`, to: pol.decider, body, decision: true, deadlineAt, refs: [`risk-phase:${p.id}`, json] });
      const row: DiagnosisRow = { v: 1, type: 'diagnosis', phase: p.id, at, by: pol.owner, json, md: mdPath, top: d.top?.id ?? null, owner: d.top?.owner ?? pol.decider, mailId, deadlineAt };
      add(row); p.diagnosis = row;
      lines.push(`진단 → OP 카드 ${head}${mailId === null ? ' (우편 없음)' : ` 우편 #${mailId}`}`);
    } else lines.push(`진단 대기 — 답 ${Object.keys(p.reports).length}/${pol.report.respondents.length} · 마감 ${p.requested.deadlineAt.slice(11, 16)}Z · 드라이런 ${p.dryrun.state}`);
  }
  return { lines, active: p.id };
}
