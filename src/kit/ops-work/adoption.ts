// KIT ops-work · adoption — GRAPH-ADOPTION-CHOKEPOINT (대표 12-11 00:2x «착지 그래프 러너가 안 쓰인 원인 분석 · 재발 방지 — 길목에서 반드시 쓰이는 구조»).
//
// S: graphs/ops/direct-land.yaml 은 12-01 에 main 에 들어왔지만 live 런 0 — 열차·land graph 는 계속 seat-state 의 옛 셸을 불렀고,
//    12-10 밤 잠금 수리가 다시 셸에 패치됐다. 같은 꼴: fed-observe · res-patrol · codex-mirror-ops · ops-script-census(전부 런 0, 옛 경로 live).
// C: «그래프 존재 = 완료» 로 닫혔다. ① 저장소 코드가 replaces 된 스크립트를 불러도 막는 규칙이 없었다(스크립트가 저장소 밖이라 리뷰·린트 밖).
//    ② 전환 칸의 완료 조건에 «호출처 전환 · live 런» 이 없었고, 판정은 baseline(same-head 영수 + focused) 으로 서명했다.
//    ③ 미등록 탐지(census)는 replaces 를 «원장에 있음» 으로 세서, 대체 선언이 옛 스크립트 경보를 껐다 — 그 탐지 그래프도 미등록이었다.
// Q: 대체를 선언한 그래프가 길목에서 반드시 쓰이게 하려면?
// A: 정책 하나(graphs/policies/graph-adoption.yaml) 위의 세 장치.
//    b) scanScriptRefs/refViolations — 저장소 코드·정책의 replaces 스크립트 실행 참조 = 규칙 시험 실패(허용 = 기한부 · 칸 · 사유).
//    c) adoptionContractGaps/adoptionCellGate — 전환 칸 계약 4단(sim 완결 · 호출처 하나씩 · 각 연결 뒤 live 숫자 · 되돌림)과
//       판정 문: 빠진 단계 · 최근 창 안 실제 런 0 · 옛 경로 실행 > 0 · 효과 후 값 없음 · 인계 칸 없음 → 서명하지 않는다.
//    d) adoptionTick — 수호자 그래프 노드가 하루 한 번 «선언됐지만 최근 런 0» · «옛 경로 live» 를 재서 그래프 주인 앞 사건을 열고,
//       관측 행(adoption.jsonl)을 남긴다(c 의 판정 문이 이 행을 읽는다).
//
// 세 얼굴: 관측 = {stateRoot}/ops-graphs/adoption.jsonl ⊕ 사건 원장 / 판단 근거 = graph-adoption.yaml ⊕ 그래프 머리 ops.replaces /
//   수복과 인계 = 그래프 주인(ops.owner) 사건 → 호출처 전환 칸 · 판정 문 거절 사유는 칸 주인에게 한 줄.
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, appendFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { runGitCommand } from '../../git-fs/runner.js';
import { parse } from 'yaml';
import type { OpsWorkEntry } from './index.js';
import type { GoalContract } from '../goal-contract/index.js';

export const GRAPH_ADOPTION_POLICY_PATH = join(import.meta.dir, '../../../graphs/policies/graph-adoption.yaml');

export interface AllowRow { readonly file: string; readonly script: string; readonly reason: string; readonly cell: string; readonly expires: string }
export interface GraphAdoptionPolicy {
  readonly references: { roots: string[]; extensions: string[]; skip: RegExp[]; markers: RegExp; allow: AllowRow[]; malformed: string[] };
  readonly cells: { markers: RegExp[]; handoffMarkers: string[]; stages: string[]; live: { windowH: number; minRows: number; legacyCalls: number } };
  readonly detect: { everyHours: number; windowH: number; idleAfterDays: number; expiryWarnDays: number; ledger: string;
    incident: { keyPrefix: string; ownerDefault: string; severity: string; maxPerTick: number } };
}

const rec = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {});
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
const num = (v: unknown, what: string): number => { if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) throw new Error(`graph-adoption policy: ${what} must be a number ≥ 0`); return v; };
const DAY = /^\d{4}-\d{2}-\d{2}$/u;

/** Parse graphs/policies/graph-adoption.yaml (pure) — a malformed policy throws; a malformed allow row is kept as a finding. */
export function parseGraphAdoptionPolicy(text: string): GraphAdoptionPolicy {
  const d = rec(parse(text));
  if (d.schema !== 1) throw new Error('graph-adoption policy: schema 1 required');
  const r = rec(d.references); const c = rec(d.cells); const live = rec(c.live); const det = rec(d.detect); const inc = rec(det.incident);
  const malformed: string[] = [];
  const allow: AllowRow[] = [];
  for (const [i, raw] of (Array.isArray(r.allow) ? r.allow : []).entries()) {
    const a = rec(raw);
    const missing = (['file', 'script', 'reason', 'cell', 'expires'] as const).filter(k => typeof a[k] !== 'string' || !(a[k] as string).trim());
    if (missing.length) { malformed.push(`allow[${i}] missing ${missing.join(', ')}`); continue; }
    if (!DAY.test(a.expires as string)) { malformed.push(`allow[${i}] expires must be YYYY-MM-DD`); continue; }
    allow.push({ file: a.file as string, script: a.script as string, reason: a.reason as string, cell: a.cell as string, expires: a.expires as string });
  }
  const markers = strs(r.markers);
  if (!markers.length) throw new Error('graph-adoption policy: references.markers required');
  return {
    references: { roots: strs(r.roots), extensions: strs(r.extensions), skip: strs(r.skip).map(s => new RegExp(s, 'u')),
      markers: new RegExp(markers.join('|'), 'u'), allow, malformed },
    cells: { markers: strs(c.markers).map(s => new RegExp(s, 'imu')), handoffMarkers: strs(c.handoff_markers), stages: strs(c.stages),
      live: { windowH: num(live.window_h, 'cells.live.window_h'), minRows: num(live.min_rows, 'cells.live.min_rows'), legacyCalls: num(live.legacy_calls, 'cells.live.legacy_calls') } },
    detect: { everyHours: num(det.every_hours, 'detect.every_hours'), windowH: num(det.window_h, 'detect.window_h'), idleAfterDays: num(det.idle_after_days, 'detect.idle_after_days'), expiryWarnDays: num(det.expiry_warn_days, 'detect.expiry_warn_days'),
      ledger: typeof det.ledger === 'string' ? det.ledger : '{stateRoot}/ops-graphs/adoption.jsonl',
      incident: { keyPrefix: typeof inc.key_prefix === 'string' ? inc.key_prefix : 'graph-adoption:', ownerDefault: typeof inc.owner_default === 'string' ? inc.owner_default : 'GUARDIAN',
        severity: typeof inc.severity === 'string' ? inc.severity : 'P1', maxPerTick: num(inc.max_per_tick, 'detect.incident.max_per_tick') } },
  };
}
export const loadGraphAdoptionPolicy = (path = GRAPH_ADOPTION_POLICY_PATH): GraphAdoptionPolicy => parseGraphAdoptionPolicy(readFileSync(path, 'utf8'));

const base = (p: string): string => p.split('/').at(-1) ?? p;

/** replaces script file name → the graphs that claim to replace it (owner = ops.owner). */
export function replacedScripts(entries: readonly OpsWorkEntry[]): Map<string, { graphId: string; file: string; owner: string; path: string }[]> {
  const out = new Map<string, { graphId: string; file: string; owner: string; path: string }[]>();
  for (const e of entries) for (const p of e.header.replaces) {
    const name = base(p);
    out.set(name, [...(out.get(name) ?? []), { graphId: e.graphId, file: e.file, owner: e.header.owner, path: p }]);
  }
  return out;
}

// ── b) references ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
export interface ScriptRef { readonly file: string; readonly line: number; readonly script: string; readonly text: string }

/** The code part of one line (comments dropped): TS/JS `//` · `*` doc lines · YAML/sh/py `#`. A YAML `replaces:` list item is the
 *  declaration itself, not a call. */
function codeOf(line: string, kind: 'js' | 'hash'): string {
  const t = line.trimStart();
  if (kind === 'js') {
    if (t.startsWith('//') || t.startsWith('*') || t.startsWith('/*')) return '';
    const i = line.search(/(^|[^:'"`])\/\/(?!\/)/u);
    return i >= 0 ? line.slice(0, i + 1) : line;
  }
  if (t.startsWith('#')) return '';
  let quote = '';
  for (let i = 0; i < line.length; i++) { // a ` #` inside quotes is text, not a comment (review #45164 r1)
    const ch = line[i]!;
    if (quote) { if (ch === quote) quote = ''; } else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '#' && i > 0 && /\s/u.test(line[i - 1]!)) return line.slice(0, i);
  }
  return line;
}

/** Pure: every non-comment line naming a replaced script next to a seat-state marker (a call into the old path). */
export function scanScriptRefs(files: readonly { path: string; text: string }[], scripts: ReadonlySet<string>, policy: GraphAdoptionPolicy): ScriptRef[] {
  const refs: ScriptRef[] = [];
  const names = [...scripts].map(s => ({ s, re: new RegExp(`(?<![A-Za-z0-9_.-])${s.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}(?![A-Za-z0-9_-])`, 'u') }));
  for (const f of files) {
    if (policy.references.skip.some(re => re.test(f.path))) continue;
    const kind = /\.(ts|mjs|js)$/u.test(f.path) ? 'js' : 'hash';
    const yamlList = /\.ya?ml$/u.test(f.path);
    f.text.split('\n').forEach((raw, i) => {
      if (yamlList && /^\s*-\s*['"]?\{seatState\}\/[^\s'"]+['"]?\s*$/u.test(raw)) return; // a replaces: item — the declaration
      const code = codeOf(raw, kind);
      if (!code.trim() || !policy.references.markers.test(code)) return;
      for (const { s, re } of names) {
        const m = re.exec(code);
        if (!m) continue;
        if (code.slice(Math.max(0, m.index - 8), m.index).includes('scripts/')) continue; // the repo's own scripts/<x>, not seat-state
        refs.push({ file: f.path, line: i + 1, script: s, text: raw.trim().slice(0, 200) });
      }
    });
  }
  return refs;
}

export interface RefVerdict { readonly unallowed: ScriptRef[]; readonly stale: AllowRow[]; readonly expired: AllowRow[]; readonly malformed: string[] }
// A date-only allowance includes the whole operating day. Midnight after it is the first invalid instant.
const DAY_MS = 86_400_000;
function remaining(a: AllowRow, now: Date): number {
  return Date.parse(`${a.expires}T00:00:00+09:00`) + DAY_MS - now.getTime();
}

export function expiryAlerts(policy: GraphAdoptionPolicy, now: Date) {
  return policy.references.allow.flatMap(row => {
    if (!row.expires) return [];
    const ms = remaining(row, now);
    if (ms > policy.detect.expiryWarnDays * DAY_MS) return [];
    const status = ms <= 0 ? 'expired' : `${Math.ceil(ms / DAY_MS)} days left`;
    return [{ row, detail: `Ratchet allow row ${row.file} -> ${row.script} (cell ${row.cell}, valid through ${row.expires} KST, ${status}). Migrate the caller or renew with a reason.` }];
  });
}

export interface AdoptionChanges {
  files: ReadonlySet<string>;
  /** Present only when the policy changed. Compare parsed rows so edits elsewhere do not implicate this allowance. */
  baseRows?: readonly AllowRow[];
}

export function adoptionChanges(repo: string, ref = process.env.ELANOUS_GATE_BASE_SHA || process.env.RATCHET_BASE_REF || 'origin/main'): AdoptionChanges {
  const git = (...args: string[]) => {
    const result = runGitCommand(repo, args);
    if (result.status !== 0) throw new Error(result.stderr || 'Cannot resolve ratchet changes');
    return result.stdout;
  };
  const base = git('merge-base', ref, 'HEAD').trim();
  const path = 'graphs/policies/graph-adoption.yaml';
  const files = new Set(git('diff', '--no-renames', '--name-only', '-z', base, '--').split('\0'));
  if (!files.has(path)) return { files };
  const baseRows = git('ls-tree', '--name-only', base, '--', path).trim()
    ? parseGraphAdoptionPolicy(git('show', `${base}:${path}`)).references.allow : [];
  return { files, baseRows };
}

/** Expiry is local to a change. Missing references and missing allowances remain repository-wide failures. */
export function refViolations(refs: readonly ScriptRef[], policy: GraphAdoptionPolicy, now: Date, changes: AdoptionChanges = { files: new Set() }): RefVerdict {
  const allow = policy.references.allow;
  const hit = (a: AllowRow, r: Pick<ScriptRef, 'file' | 'script'>) => a.file === r.file && a.script === r.script;
  const expired = allow.filter(a => a.expires && remaining(a, now) <= 0 && (changes.files.has(a.file)
    || (changes.baseRows && !changes.baseRows.some(b => hit(a, b) && b.cell === a.cell && b.reason === a.reason && b.expires === a.expires))));
  return {
    unallowed: refs.filter(r => !allow.some(a => hit(a, r) && !expired.includes(a))),
    stale: allow.filter(a => !refs.some(r => hit(a, r))),
    expired,
    malformed: policy.references.malformed,
  };
}

/** Live: the repo's files under the policy roots (by extension). */
export function repoFiles(repo: string, policy: GraphAdoptionPolicy): { path: string; text: string }[] {
  const out: { path: string; text: string }[] = [];
  const walk = (dir: string) => {
    let names: string[] = [];
    try { names = readdirSync(dir); } catch { return; }
    for (const n of names) {
      if (n === 'node_modules' || n.startsWith('.')) continue;
      const p = join(dir, n);
      let st; try { st = statSync(p); } catch { continue; }
      if (st.isDirectory()) walk(p);
      else if (policy.references.extensions.some(x => n.endsWith(x))) { try { out.push({ path: relative(repo, p), text: readFileSync(p, 'utf8') }); } catch { /* unreadable */ } }
    }
  };
  for (const r of policy.references.roots) walk(join(repo, r));
  return out;
}

// ── c) conversion cells ───────────────────────────────────────────────────────────────────────────────────────────────────────
/** The contract's adoption block (goal-contract@1 keeps unknown keys) — the four stages of a script → graph/plugin cutover. */
export interface AdoptionBlock {
  graph?: string;
  /** ① sim completion: the scene that runs the graph end to end on a replayed real ledger, diff vs the old path = 0 */
  sim?: { ref?: string; replay?: string; diff_zero?: boolean };
  /** ② one caller at a time — each caller its own sub-cell */
  callers?: { id?: string; cell?: string; file?: string }[];
  /** ③ live numbers after each connection: rows in the window ⊕ old-path calls ⊕ the effect metric before/after */
  live?: { window_h?: number; min_rows?: number; legacy_calls?: number; effect?: { metric?: string; before?: string | number } };
  /** ④ the rollback switch (policy key · env · flag) that puts the old path back without a code change */
  rollback?: string;
}
export const adoptionBlock = (contract: unknown): AdoptionBlock | null => {
  const a = rec(contract).adoption;
  return a && typeof a === 'object' ? a as AdoptionBlock : null;
};

export interface CellLike { readonly id: string; readonly title?: string; readonly doneCriterion?: string; readonly evidence?: string; readonly contract?: GoalContract | unknown }

export function isAdoptionCell(cell: CellLike, policy: GraphAdoptionPolicy): boolean {
  if (adoptionBlock(cell.contract)) return true;
  const text = `${cell.title ?? ''}\n${cell.doneCriterion ?? ''}`;
  return policy.cells.markers.some(re => re.test(text));
}

/** Pure lint: the stages the adoption block lacks (policy cells.stages order) — [] = complete. No block = every stage. */
export function adoptionContractGaps(contract: unknown, policy: GraphAdoptionPolicy): string[] {
  const a = adoptionBlock(contract);
  const has: Record<string, boolean> = {
    sim: !!(a?.sim && a.sim.ref && a.sim.replay && a.sim.diff_zero === true),
    callers: !!(a?.callers?.length && a.callers.every(c => c.id && c.cell && c.file)),
    live: !!(a?.live && (a.live.min_rows ?? 0) >= 1 && a.live.legacy_calls === 0 && a.live.effect?.metric && a.live.effect.before !== undefined),
    rollback: typeof a?.rollback === 'string' && a.rollback.trim().length > 0,
  };
  return policy.cells.stages.filter(s => !has[s]);
}

/** One observation row of a graph (adoption.jsonl · written by the detect tick). */
export interface AdoptionObserved {
  readonly at: string; readonly graphId: string; readonly file: string; readonly owner: string; readonly windowH: number;
  readonly runs: number; readonly okRuns: number; readonly legacyCalls: number | null; readonly legacySources: readonly string[];
  readonly registered: boolean; readonly lastRunAt: string | null;
  /** runs read from the step ledger — completion is known only for these (graph-runs dirs count as runs, not as completed) */
  readonly ledgerRuns?: number;
  /** Number of step-ledger rows in the window; null means the ledger could not be measured. */
  readonly ledgerRows?: number | null;
}

export type GateVerdict = { need: 'n/a' } | { need: 'met'; note: string } | { need: 'missing'; why: string };
const graphIdOf = (graph: string | undefined): string | null => (graph ? base(graph).replace(/\.ya?ml$/u, '') : null);

/** The judge door for one cell — before the baseline, before any LLM. A conversion cell signs only with the four stages declared,
 *  a fresh observation (window) with real runs ≥ min and old-path calls ≤ allowed, an «effect-after:» line, and — when its done-when
 *  asks for handoff cells — a «handoff: ID …» line. Any cell whose done-when asks for handoff cells needs that line too. */
export function adoptionCellGate(cell: CellLike, observe: (graphId: string) => AdoptionObserved | null, policy: GraphAdoptionPolicy, now: Date): GateVerdict {
  const ev = cell.evidence ?? '';
  const wantsHandoff = policy.cells.handoffMarkers.some(m => (cell.doneCriterion ?? '').includes(m));
  const handoffOk = !wantsHandoff || /^\s*handoff:\s*[A-Z][A-Z0-9-]+/mu.test(ev);
  if (!isAdoptionCell(cell, policy)) {
    return handoffOk ? { need: 'n/a' } : { need: 'missing', why: '인계 칸 없음 — 완료 조건이 칸 인계를 요구하는데 근거에 «handoff: <칸 id> …» 줄이 없다(baseline 폴백으로 서명하지 않음)' };
  }
  const gaps = adoptionContractGaps(cell.contract, policy);
  if (gaps.length) return { need: 'missing', why: `전환 칸 계약 4단 미비 — 빠진 단계 ${gaps.join(' · ')} (contract.adoption: sim 완결 · 호출처별 하위 칸 · live 숫자 · 되돌림 스위치)` };
  const a = adoptionBlock(cell.contract)!;
  const id = graphIdOf(a.graph);
  if (!id) return { need: 'missing', why: '전환 칸 계약에 adoption.graph 없음' };
  const o = observe(id);
  const windowH = Math.min(a.live?.window_h ?? policy.cells.live.windowH, policy.cells.live.windowH); // a cell may narrow, never widen (r2)
  const minRows = Math.max(a.live?.min_rows ?? 0, policy.cells.live.minRows);
  const legacyMax = Math.min(a.live?.legacy_calls ?? 0, policy.cells.live.legacyCalls);
  if (!o) return { need: 'missing', why: `전환 칸 live 관측 없음 — ${id} 의 adoption 관측 행이 없다(수호자 adoption 노드가 재면 다음 틱에 다시 판정)` };
  const validCount = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;
  if (o.graphId !== id || !validCount(o.runs) || !validCount(o.okRuns) || !validCount(o.legacyCalls) || !Array.isArray(o.legacySources) || !o.legacySources.every(s => typeof s === 'string')) {
    return { need: 'missing', why: `전환 칸 관측 행이 유효하지 않음 — ${id}` };
  }
  // Resource patrol is trigger-driven; directly invoked graphs need no trigger registration.
  if (id === 'res-patrol' && o.registered !== true) return { need: 'missing', why: `Adoption graph is not confirmed registered — ${id}; measure again` };
  if (!validCount(o.ledgerRuns) || !validCount(o.ledgerRows)) return { need: 'missing', why: `Adoption observation has missing or invalid counts — ${id}; measure again` };
  const ageH = (now.getTime() - Date.parse(o.at)) / 3_600_000;
  if (!(ageH >= 0 && ageH <= windowH)) return { need: 'missing', why: `전환 칸 live 관측이 낡음 — ${id} 관측 ${o.at} (${Math.round(ageH)}h 전 > ${windowH}h)` };
  if (!Number.isFinite(o.windowH) || o.windowH <= 0 || o.windowH !== windowH) return { need: 'missing', why: `전환 칸 관측 창 불일치 — ${id} 관측 ${o.windowH}h, 필요 ${windowH}h (관측을 다시 실행)` };
  if (o.runs < minRows) return { need: 'missing', why: `전환 칸 실제 런 부족 — ${id} 최근 ${o.windowH}h 런 ${o.runs} < ${minRows} (연결만으론 완료 아님)` };
  if (o.okRuns > o.runs) return { need: 'missing', why: `전환 칸 관측 행이 유효하지 않음 — ${id} 완료 런이 전체 런보다 많음` };
  // runs that never complete are no adoption either (rail: 38 runs, all incident · review #45164 r2)
  if (o.okRuns < minRows) return { need: 'missing', why: `전환 칸 완료 런 부족 — ${id} 최근 ${o.windowH}h 런 ${o.runs} 중 완료 ${o.okRuns} < ${minRows} (돌지만 결과가 기대와 다름${(o.ledgerRuns ?? 0) === 0 ? ' · 단계 원장 런 0 — 완료는 ops-graphs/<id>.jsonl 단계 원장으로만 잰다' : ''})` };
  if (o.ledgerRuns! < minRows || o.ledgerRows! < minRows) return { need: 'missing', why: `Adoption step ledger runs insufficient — ${id}: ${o.ledgerRuns} < ${minRows}` };
  if (o.legacyCalls! > legacyMax) return { need: 'missing', why: `옛 경로가 아직 live — ${id} 최근 ${o.windowH}h 옛 경로 실행 ${o.legacyCalls} (${o.legacySources.slice(0, 3).join(' · ')})` };
  const lastRun = typeof o.lastRunAt === 'string' ? Date.parse(o.lastRunAt) : NaN;
  if (!Number.isFinite(lastRun) || lastRun > Date.parse(o.at) || lastRun < now.getTime() - windowH * 3_600_000) {
    return { need: 'missing', why: `전환 칸 최근 실제 런 시각 없음 — ${id} 최근 ${windowH}h` };
  }
  const after = /^\s*effect-after:\s*(.+)$/mu.exec(ev)?.[1]?.trim();
  if (!after) return { need: 'missing', why: `효과 후 값 없음 — 근거에 «effect-after: ${a.live?.effect?.metric} <값>» 줄(전 ${a.live?.effect?.before})` };
  if (!handoffOk) return { need: 'missing', why: '인계 칸 없음 — 근거에 «handoff: <칸 id> …» 줄이 없다' };
  return { need: 'met', note: `adoption ${id}: 런 ${o.runs}/${o.windowH}h · 옛 경로 ${o.legacyCalls} · 효과 ${a.live?.effect?.metric} ${a.live?.effect?.before} → ${after}` };
}

/** Live: the newest observation row of a graph in the adoption ledger (null = none). */
export function latestAdoption(ledgerPath: string, graphId: string): AdoptionObserved | null {
  let text = '';
  try { text = readFileSync(ledgerPath, 'utf8'); } catch { return null; }
  let best: AdoptionObserved | null = null;
  for (const line of text.split('\n')) {
    if (!line.includes(`"${graphId}"`)) continue;
    try { const r = JSON.parse(line) as AdoptionObserved; if (r.graphId === graphId && (!best || r.at > best.at)) best = r; } catch { /* torn line */ }
  }
  // Upgrade legacy observations on demand, independently of the daily stamp.
  // The ledger is measured in the original window, not fabricated or persisted.
  if (best && best.ledgerRows === undefined && typeof best.at === 'string' && Number.isFinite(Date.parse(best.at)) && Number.isFinite(best.windowH) && best.windowH > 0 && /^[A-Za-z0-9_-]+$/u.test(graphId)) {
    const until = new Date(best.at);
    const measured = liveRuns(dirname(dirname(ledgerPath)), graphId, new Date(until.getTime() - best.windowH * 3_600_000), until);
    const ledgerRuns = best.ledgerRuns === undefined ? measured.ledgerRuns :
      typeof best.ledgerRuns === 'number' && Number.isSafeInteger(best.ledgerRuns) && best.ledgerRuns >= 0 ? Math.min(best.ledgerRuns, measured.ledgerRuns) : best.ledgerRuns;
    return { ...best, ledgerRuns, ledgerRows: measured.ledgerRows };
  }
  return best;
}

// ── d) detect ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────
export interface AdoptionFinding { readonly key: string; readonly graphId: string; readonly owner: string; readonly kind: 'idle' | 'legacy-live' | 'failing' | 'allow-expiring'; readonly detail: string }
export interface DetectInput {
  readonly cellOwnerOf?: (cell: string) => string | null;
  readonly entries: readonly OpsWorkEntry[];
  /** when the graph file entered the repo (null = unknown → not «idle» yet) */
  declaredAt(file: string): Date | null;
  /** real runs of the graph in the window (step ledger run ids ⊕ graph-runs dirs) */
  runs(graphId: string, since: Date): { runs: number; okRuns: number; lastRunAt: string | null; ledgerRuns?: number; ledgerRows?: number | null };
  /** Null count means at least one source could not be measured. */
  legacy(entry: OpsWorkEntry, since: Date): { count: number | null; knownCount?: number; sources: string[] };
  registered(entry: OpsWorkEntry): boolean;
  readonly policy: GraphAdoptionPolicy;
  readonly now: Date;
}

/** Pure: one row per ops graph that claims to replace something or declares a trigger, and the findings. */
export function adoptionFindings(input: DetectInput): { rows: AdoptionObserved[]; findings: AdoptionFinding[] } {
  const { policy, now } = input; const d = policy.detect;
  const since = new Date(now.getTime() - d.windowH * 3_600_000);
  const rows: AdoptionObserved[] = []; const findings: AdoptionFinding[] = [];
  for (const e of input.entries) {
    const r = input.runs(e.graphId, since);
    const legacy = e.header.replaces.length ? input.legacy(e, since) : { count: 0, sources: [] };
    const registered = input.registered(e);
    const owner = e.header.owner || d.incident.ownerDefault;
    rows.push({ at: now.toISOString(), graphId: e.graphId, file: e.file, owner, windowH: d.windowH, runs: r.runs, okRuns: r.okRuns,
      legacyCalls: legacy.count, legacySources: legacy.sources.slice(0, 5), registered, lastRunAt: r.lastRunAt, ledgerRuns: r.ledgerRuns, ledgerRows: r.ledgerRows ?? null });
    const declared = input.declaredAt(e.file);
    const old = declared ? (now.getTime() - declared.getTime()) / 86_400_000 >= d.idleAfterDays : false;
    if (r.runs === 0 && old && (e.header.replaces.length || registered)) {
      findings.push({ key: `${d.incident.keyPrefix}idle:${e.graphId}`, graphId: e.graphId, owner, kind: 'idle',
        detail: `선언됐지만 최근 ${d.windowH}h 실제 런 0 — ${e.file}(주인 ${owner} · ${registered ? '등록됨' : '트리거 미등록'} · 마지막 런 ${r.lastRunAt ?? '없음'})` +
          `${e.header.replaces.length ? ` · 대체 대상 ${e.header.replaces.map(base).join(', ')}` : ''} — 처방: 호출처를 그래프 문으로 하나씩 연결(전환 칸 계약 4단 · graphs/policies/graph-adoption.yaml) 또는 그래프 은퇴` });
    }
    // «실제로 돌았나 · 결과가 기대와 맞나» (대표 12-11 00:4x): step-ledger runs that never reach `done` ok = it runs but never works
    if ((r.ledgerRuns ?? 0) > 0 && r.okRuns === 0) {
      findings.push({ key: `${d.incident.keyPrefix}failing:${e.graphId}`, graphId: e.graphId, owner, kind: 'failing',
        detail: `돌지만 결과가 기대와 다름 — ${e.file} 최근 ${d.windowH}h 런 ${r.ledgerRuns} 중 완료(ok) 0${e.header.effect ? ` · 기대 효과: ${e.header.effect}` : ''} — 처방: 단계 원장 ops-graphs/${e.graphId}.jsonl 의 첫 실패 노드부터` });
    }
    if ((legacy.knownCount ?? legacy.count ?? 0) > 0) {
      findings.push({ key: `${d.incident.keyPrefix}legacy-live:${e.graphId}`, graphId: e.graphId, owner, kind: 'legacy-live',
        detail: `대체한다면서 옛 경로가 live — ${e.file} 가 대체하는 ${e.header.replaces.map(base).join(', ')} 옛 경로 흔적 ${legacy.knownCount ?? legacy.count}(최근 ${d.windowH}h 트리거 발화·shim 호출 ⊕ 지금 등록·실행 중인 crontab·launchd·프로세스) (${legacy.sources.slice(0, 3).join(' · ')}) · 그래프 런 ${r.runs} — 처방: 그 호출처를 그래프 문으로 옮기고 옛 경로는 얇은 shim(caller 기록) → 은퇴` });
    }
  }
  // Give expiry cards priority within the daily incident budget.
  const owners = replacedScripts(input.entries);
  for (const { row: a, detail } of expiryAlerts(policy, now)) {
    const graph = owners.get(a.script)?.[0];
    const owner = input.cellOwnerOf?.(a.cell)?.split('/')[0]?.trim() || graph?.owner || d.incident.ownerDefault;
    findings.unshift({ key: `${d.incident.keyPrefix}allow-expiring:${a.cell}:${a.file}:${a.script}`, graphId: graph?.graphId ?? '-', owner, kind: 'allow-expiring', detail });
  }
  return { rows, findings };
}

export interface AdoptionTickPorts {
  readonly stampPath: string; readonly ledgerPath: string;
  openKeys(): string[];
  raise(f: AdoptionFinding): string;
  resolve(key: string, why: string): void;
}
/** One detect tick: at most once per every_hours (stamp) → rows appended to the adoption ledger · findings raised (≤ max_per_tick)
 *  to the graph owner · open adoption incidents no longer found are resolved. */
export function adoptionTick(input: DetectInput, ports: AdoptionTickPorts): { skipped: boolean; rows: number; raised: { key: string; outcome: string }[]; resolved: string[]; deferred: number } {
  const { policy, now } = input;
  try {
    const last = Date.parse(readFileSync(ports.stampPath, 'utf8').trim());
    if (Number.isFinite(last) && now.getTime() - last < policy.detect.everyHours * 3_600_000) return { skipped: true, rows: 0, raised: [], resolved: [], deferred: 0 };
  } catch { /* first tick */ }
  // the stamp is the claim: a measure that times out (crontab · launchd · ps on a loaded host) waits for the next day instead of
  // retrying every guardian pulse (review #45164 r1)
  mkdirSync(dirname(ports.ledgerPath), { recursive: true });
  writeFileSync(ports.stampPath, now.toISOString());
  const { rows, findings } = adoptionFindings(input);
  if (rows.length) appendFileSync(ports.ledgerPath, rows.map(r => JSON.stringify(r) + '\n').join(''));
  const raised = findings.slice(0, policy.detect.incident.maxPerTick).map(f => ({ key: f.key, outcome: ports.raise(f) }));
  const live = new Set(findings.map(f => f.key));
  const resolved: string[] = [];
  const incomplete = rows.some(r => r.legacyCalls === null || r.ledgerRows === null || r.ledgerRows === undefined);
  for (const key of ports.openKeys()) {
    if (incomplete || !key.startsWith(policy.detect.incident.keyPrefix) || live.has(key)) continue;
    ports.resolve(key, 'no longer found by the daily adoption measure'); resolved.push(key);
  }
  return { skipped: false, rows: rows.length, raised, resolved, deferred: Math.max(0, findings.length - raised.length) };
}

// ── live readers ──────────────────────────────────────────────────────────────────────────────────────────────────────────────
/** Runs of a graph since `since`: distinct run ids in {stateRoot}/ops-graphs/<id>.jsonl ⊕ run dirs in {stateRoot}/graph-runs/<id>. */
export function liveRuns(stateRoot: string, graphId: string, since: Date, until?: Date): { runs: number; okRuns: number; lastRunAt: string | null; ledgerRuns: number; ledgerRows: number | null } {
  const ids = new Set<string>(); const failed = new Set<string>(); const last = new Map<string, { at: string; outcome?: string }>(); let lastAt: string | null = null;
  let ledgerRows: number | null = 0;
  try {
    for (const line of readFileSync(join(stateRoot, 'ops-graphs', `${graphId}.jsonl`), 'utf8').split('\n')) {
      if (!line) continue;
      try {
        const r = JSON.parse(line) as { at?: string; runId?: string; outcome?: string; builtin?: string };
        if (!r.at || !r.runId || !Number.isFinite(Date.parse(r.at))) { ledgerRows = null; continue; }
        if (until && Date.parse(r.at) > until.getTime()) continue;
        if (!lastAt || r.at > lastAt) lastAt = r.at;
        if (Date.parse(r.at) < since.getTime()) continue;
        if (ledgerRows !== null) ledgerRows++;
        ids.add(r.runId);
        // a run completed when it raised no incident AND its last row is ok — a tolerated step fail followed by ok steps (rail
        // trigger-register) completed · a run that stopped on a fail (lock busy · a graph without an incident node) did not ·
        // no `done` builtin needed (direct-land has none) — review #45164 r1/r2 · #45175 r1
        if (r.builtin === 'incident') failed.add(r.runId); // the graph's own failure terminal
        const prev = last.get(r.runId);
        if (!prev || r.at >= prev.at) last.set(r.runId, { at: r.at, ...(r.outcome ? { outcome: r.outcome } : {}) });
      } catch { ledgerRows = null; }
    }
  } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') ledgerRows = null; }
  const ledgerRuns = ids.size;
  const okRuns = [...ids].filter(id => !failed.has(id) && last.get(id)?.outcome === 'ok').length;
  const dir = join(stateRoot, 'graph-runs', graphId);
  if (existsSync(dir)) {
    try {
      for (const n of readdirSync(dir)) {
        let m = 0; try { m = statSync(join(dir, n)).mtimeMs; } catch { continue; }
        const at = new Date(m).toISOString();
        if (!lastAt || at > lastAt) lastAt = at;
        if (m >= since.getTime()) ids.add(n);
      }
    } catch { /* unreadable */ }
  }
  return { runs: ids.size, okRuns, lastRunAt: lastAt, ledgerRuns, ledgerRows };
}

/** Step-ledger rows whose caller is a legacy shim (the old path still being the entrance) since `since`. */
export function legacyShimRows(stateRoot: string, graphId: string, since: Date): number | null {
  let n = 0;
  try {
    for (const line of readFileSync(join(stateRoot, 'ops-graphs', `${graphId}.jsonl`), 'utf8').split('\n')) {
      if (!line) continue;
      try {
        const r = JSON.parse(line) as { at?: string; caller?: string };
        if (!r.at || !Number.isFinite(Date.parse(r.at))) return null;
        if (Date.parse(r.at) >= since.getTime() && r.caller?.startsWith('legacy-shim:')) n++;
      } catch { return null; }
    }
  } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return null; }
  return n;
}

if (import.meta.main && (process.argv.includes('--tick') || process.argv.includes('--dry'))) void (async () => {
  const { homedir } = await import('node:os');
  const { execFileSync } = await import('node:child_process');
  const { listOpsWork, loadOpsWorkPolicy, OPS_WORK_REPO } = await import('./index.js');
  const census = await import('./census.js');
  const policy = loadGraphAdoptionPolicy();
  const opsPolicy = loadOpsWorkPolicy();
  const home = homedir();
  const stateRoot = process.env.ELANOUS_STATE_DIR || (await import('../../instance/resolve.js')).effectiveInstanceRoot();
  const seatState = (await import('../../loops/trigger-cli.js')).seatStateRoot();
  const entries = listOpsWork(OPS_WORK_REPO).filter(e => e.header.replaces.length || /^graphs\/ops\//u.test(e.file));
  const { sightings, unread } = census.collectSightings(census.liveCensusReaders(home), opsPolicy, home);
  // the trigger registry: which graphs are registered, and seat-state triggers that fired a replaced script in the window
  let triggerRows: { graphId: string; file: string }[] = []; let registryReadable = false; let firesSince: (graphId: string, since: Date) => number = () => 0;
  try {
    const { Database } = await import('bun:sqlite');
    const reg = await import('../../loops/trigger-ledger-read.js');
    const db = new Database(reg.triggerRegistryPath(stateRoot), { readonly: true });
    triggerRows = reg.listTriggers(db).map(r => ({ graphId: r.graphId, file: String((r as { file?: string }).file ?? '') }));
    firesSince = (g, since) => reg.listFires(db, g, 200).filter(f => f.dispatchedAt && Date.parse(f.dispatchedAt) >= since.getTime()).length;
    registryReadable = true;
  } catch { /* registry unreadable → registered false · no trigger fires counted */ }
  const fileText = (p: string): string | null => { try { return readFileSync(p.startsWith('/') ? p : join(OPS_WORK_REPO, p), 'utf8'); } catch { return null; } };
  const expand = (p: string) => census.normalizeScriptPath(p.replaceAll('{seatState}', seatState), home);
  const input: DetectInput = {
    entries, policy, now: new Date(),
    cellOwnerOf: (await import('../mail-route/hand-cells.js')).workingBoardHandCellLookups().cellOwnerOf,
    declaredAt: file => { try { const s = execFileSync('git', ['-C', OPS_WORK_REPO, 'log', '--diff-filter=A', '--format=%cI', '-1', '--', file], { encoding: 'utf8', timeout: 10_000 }).trim(); return s ? new Date(s) : null; } catch { return null; } },
    runs: (g, since) => liveRuns(stateRoot, g, since),
    registered: e => triggerRows.some(t => t.graphId === e.graphId && (t.file === e.file || t.file.endsWith(`/${e.file}`))),
    legacy: (e, since) => {
      const paths = new Set(e.header.replaces.map(expand)); const names = new Set(e.header.replaces.map(base));
      const sources: string[] = []; let count = 0; let unknown = unread.length > 0 || !registryReadable;
      for (const s of sightings) if (paths.has(s.path) && !policy.references.skip.some(re => re.test(s.path))) { count++; sources.push(`${s.source}:${base(s.path)}`); }
      for (const t of triggerRows) {
        if (!t.file || t.file.startsWith('graphs/') || t.graphId === e.graphId || policy.references.skip.some(re => re.test(t.file))) continue;
        const body = fileText(t.file);
        if (body === null) { unknown = true; continue; }
        if (![...names].some(n => body.includes(n))) continue;
        try {
          const n = firesSince(t.graphId, since);
          if (n) { count += n; sources.push(`trigger:${t.graphId}×${n}`); }
        } catch { unknown = true; }
      }
      const shim = legacyShimRows(stateRoot, e.graphId, since);
      if (shim === null) unknown = true;
      else if (shim) { count += shim; sources.push(`legacy-shim×${shim}`); }
      if (unknown) sources.push(`unread:${unread.join(',') || 'registry/ledger'}`);
      return { count: unknown ? null : count, knownCount: count, sources };
    },
  };
  if (process.argv.includes('--dry')) { // measure only — no ledger row, no incident (observation for an operator or a scene)
    const { rows, findings } = adoptionFindings(input);
    console.log(JSON.stringify({ outcome: 'ok', dry: true, rows: rows.map(r => `${r.graphId} runs=${r.runs} ok=${r.okRuns} legacy=${r.legacyCalls} ${r.legacySources.join(',')} reg=${r.registered}`), findings: findings.map(f => `${f.key} → ${f.owner}`) }));
    process.exit(0);
  }
  const live = await import('../incident/live.js'); const kit = await import('../incident/index.js');
  const io = live.liveIncidentIo(stateRoot, live.msgStoreMail(policy.detect.incident.ownerDefault));
  const ledgerPath = policy.detect.ledger.replaceAll('{stateRoot}', stateRoot);
  const tick = adoptionTick(input, {
    stampPath: join(dirname(ledgerPath), 'adoption.stamp'), ledgerPath,
    openKeys: () => (io ? kit.readIncidents(io).filter(i => i.state !== 'resolved').map(i => i.key) : []),
    raise: f => (io ? kit.raise(io, { key: f.key, owner: f.owner, severity: policy.detect.incident.severity, detail: f.detail, by: 'graph:guardian/graph-adoption' }, new Date()).outcome : 'no-policy'),
    resolve: (key, why) => { if (io) kit.resolve(io, key, { by: 'graph:guardian/graph-adoption', why }, new Date()); },
  });
  console.log(JSON.stringify({ outcome: 'ok', ...tick }));
})();
