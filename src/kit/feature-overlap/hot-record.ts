// kit/feature-overlap/hot-record — LAND-SMART-MERGE-NOT-REFUSE ③ ⊕ 대표 12-01 06:0x «DSP·런닥터·리뷰 셋 사이에 맥락이 공유되면
// 미리 대응하고 스마트머지가 쉬워진다». ONE overlap record per cell on the feature-overlap ledger — no new source of truth:
// <stateRoot>/feature-overlap/hot-records.jsonl (append-only rows; the record = the fold of a cell's rows).
//
// S: the land graph met «three PRs added entries to the same registry» only at land time (11-30 night: 3 refusals in 2 h).
// C: the facts existed at claim (the cell names its paths · the hot files are known), while the hand worked (its real diff) and
//    at review (both heads) — three seats each saw a piece and nobody wrote it down for the next one.
// A: one record, four roles, each its own row kind:
//    predict  DSP at assignment / claim: predicted hot files (cell paths ∩ hot ⊕ the same-shape past PR files ∩ hot) · registry or
//             not · the lead PR to land first → one brief line for the hand («핫파일: X · 등록부형이라 자동 병합됨» | «의미 충돌
//             위험 → 먼저 착지할 PR #N 뒤로»). Never blocks the assignment.
//    actual   the PR's real changed files (the land graph sees them every tick).
//    alert    RUN-DOCTOR: the hand's real files overlap another in-flight record → one line to that hand («등록부는 추가만 · #N 먼저
//             착지 예정 · 착지 전 origin/main 병합») · once per (cell, other).
//    review   REVIEW-LOOP: «smart-merge 예상: auto|semantic» from a registry 3-way merge of the two heads · semantic = one finding.
//    land     the land graph: smart-merge result (auto-merged | semantic-conflict) → the hit rate of the prediction (④).
//
// 세 얼굴: 관측 = the ledger rows ⊕ `hitRate()` (predicted ∩ actual hot files / actual hot files · forecast right / forecasts) /
//          판단 근거 = kit/smart-merge policy.yaml `registry_files` (which hot files merge by key) ⊕ registry-merge.ts (the merge
//          itself decides auto vs semantic) / 수복과 인계 = the brief line (DSP) · the hand line (RUN-DOCTOR) · the review finding.
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export type HotRowKind = 'predict' | 'actual' | 'alert' | 'review' | 'land' | 'retire';
export interface HotRow {
  readonly at: string; readonly kind: HotRowKind; readonly cell: string;
  readonly pid?: number;
  readonly head?: string;
  readonly pr?: number; readonly seat?: string;
  readonly files?: readonly string[];
  /** predict / actual: the hot files of `files` that are registries (merge by key) */
  readonly registry?: readonly string[];
  /** predict: the PR that lands first on these files · alert: the other in-flight PR */
  readonly lead?: number | null;
  /** alert: the other record's cell */
  readonly other?: string;
  readonly forecast?: 'auto' | 'semantic';
  /** land: the smart-merge result of a head · `landed` = merged on main (closes the record) */
  readonly result?: 'auto-merged' | 'semantic-conflict' | 'landed';
  readonly line?: string;
  readonly synthetic?: boolean;
}
export interface HotRecord {
  readonly pid?: number;
  readonly cell: string; pr: number | null; seat: string | null;
  predicted: string[]; actual: string[] | null; registry: string[]; lead: number | null;
  alerts: string[]; forecast: 'auto' | 'semantic' | null;
  /** any smart-merge semantic conflict on this record · any auto merge · landed on main */
  semantic: boolean; merged: boolean; closed: boolean;
}

export const hotLedgerPath = (stateRoot: string) => join(stateRoot, 'feature-overlap', 'hot-records.jsonl');
export function readHotRows(stateRoot: string): HotRow[] {
  const p = hotLedgerPath(stateRoot);
  if (!existsSync(p)) return [];
  return readFileSync(p, 'utf8').split('\n').flatMap(l => { if (!l.trim()) return []; try { return [JSON.parse(l) as HotRow]; } catch { return []; } });
}
export function appendHotRow(stateRoot: string, row: HotRow): void {
  const p = hotLedgerPath(stateRoot);
  mkdirSync(dirname(p), { recursive: true });
  appendFileSync(p, `${JSON.stringify(row)}\n`);
}

/** The records: one per cell, the fold of its rows in order. */
export function hotRecords(rows: readonly HotRow[]): Map<string, HotRecord> {
  const m = new Map<string, HotRecord>();
  for (const r of rows) {
    const rec = m.get(r.cell) ?? { cell: r.cell, pr: null, seat: null, predicted: [], actual: null, registry: [], lead: null, alerts: [], forecast: null, semantic: false, merged: false, closed: false };
    if (r.kind === 'retire') { rec.closed = true; m.set(r.cell, rec); continue; }
    if (r.kind === 'actual' && r.head) { rec.closed = false; rec.alerts = []; rec.forecast = null; }
    if (r.pr !== undefined) rec.pr = r.pr;
    if (r.seat) rec.seat = r.seat;
    if (r.kind === 'predict') { if (r.cell.startsWith('fleet:')) rec.closed = false; rec.predicted = [...(r.files ?? [])]; rec.registry = [...(r.registry ?? [])]; rec.lead = r.lead ?? null; }
    if (r.kind === 'actual') { rec.actual = [...(r.files ?? [])]; rec.registry = [...new Set([...rec.registry, ...(r.registry ?? [])])]; }
    if (r.kind === 'alert' && r.other) rec.alerts.push(r.other);
    if (r.kind === 'review' && r.forecast) rec.forecast = r.forecast;
    if (r.kind === 'land' && r.result === 'semantic-conflict') rec.semantic = true;
    if (r.kind === 'land' && r.result === 'auto-merged') rec.merged = true;
    if (r.kind === 'land' && r.result === 'landed') rec.closed = true;
    m.set(r.cell, r.pid ? { ...rec, pid: r.pid } : rec);
  }
  for (const r of m.values()) if (r.pid && !r.closed) {
    try { process.kill(r.pid, 0); } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ESRCH') r.closed = true; }
  }
  return m;
}
const filesOf = (r: HotRecord) => r.actual ?? r.predicted;
const open = (r: HotRecord) => !r.closed;

// ── (a) DSP: predict at assignment ───────────────────────────────────────────────────────────────────────────────────

export interface PredictInput {
  readonly cell: string; readonly seat?: string | null;
  /** the cell's named paths (kit/feature-overlap predictedPaths(cell text)) */
  readonly cellPaths: readonly string[];
  /** files of past PRs of the same shape (same cell prefix / same area) — optional */
  readonly pastFiles?: readonly string[];
  /** hot files (registry list ⊕ 7-day churn top) and which of them are registries */
  readonly hot: readonly string[]; readonly registries: readonly string[];
}
/** The prediction row ⊕ the hand's brief line (null when no hot file is predicted). Never refuses. */
export function dspPredict(rows: readonly HotRow[], i: PredictInput, now: Date): { row: HotRow; line: string } | null {
  const files = [...new Set([...i.cellPaths, ...(i.pastFiles ?? [])])].filter(f => i.hot.includes(f)).sort();
  if (!files.length) return null;
  const registry = files.filter(f => i.registries.includes(f));
  const others = [...hotRecords(rows).values()].filter(r => r.cell !== i.cell && open(r) && filesOf(r).some(f => files.includes(f)));
  const lead = others.map(r => r.pr).filter((n): n is number => typeof n === 'number').sort((a, b) => a - b)[0] ?? null;
  const semantic = files.filter(f => !registry.includes(f) && others.some(r => filesOf(r).includes(f)));
  const parts = [`핫파일: ${files.join(' · ')}`];
  if (registry.length) parts.push(`${registry.join(' · ')} 는 등록부형이라 자동 병합됨(키 추가만 · 같은 키 다른 값은 재작업)`);
  if (semantic.length) parts.push(`의미 충돌 위험 ${semantic.join(' · ')}${lead ? ` → 먼저 착지할 PR #${lead} 뒤로` : ' → 같은 파일 진행 칸이 먼저 착지'}`);
  const line = parts.join(' · ');
  return { row: { at: now.toISOString(), kind: 'predict', cell: i.cell, ...(i.seat ? { seat: i.seat } : {}), files, registry, lead, line }, line };
}

// ── actual: the PR's real files (land graph tick) ────────────────────────────────────────────────────────────────────

/** An `actual` row when the record's PR files are new or changed · null otherwise. */
export function actualRow(rows: readonly HotRow[], cell: string, pr: number, files: readonly string[], hot: readonly string[], registries: readonly string[], now: Date): HotRow | null {
  // The train owns the complete file list once it has seen this PR. Land only supplies older prediction-only records.
  if (rows.some(r => r.pr === pr && r.head)) return null;
  const rec = hotRecords(rows).get(cell);
  if (!rec) return null;
  const hotFiles = files.filter(f => hot.includes(f) || rec.predicted.includes(f)).sort();
  if (rec.actual && rec.actual.join('\n') === hotFiles.join('\n') && rec.pr === pr) return null;
  return { at: now.toISOString(), kind: 'actual', cell, pr, files: hotFiles, registry: hotFiles.filter(f => registries.includes(f)) };
}

/** The record a PR belongs to: a record cell id named in the PR's title / branch / body (word-bounded) · null = none. */
export function matchRecordCell(rows: readonly HotRow[], pr: { number: number; title?: string; headRef?: string | null; body?: string | null }): string | null {
  for (let i = rows.length - 1; i >= 0; i--) if (rows[i]!.pr === pr.number) return rows[i]!.cell;
  const hay = `${pr.title ?? ''}\n${pr.headRef ?? ''}\n${pr.body ?? ''}`.toUpperCase();
  for (const r of hotRecords(rows).values()) {
    if (r.pr === pr.number) return r.cell;
    if (r.pr !== null || r.closed || r.pid || r.cell.startsWith('fleet:')) continue;
    const id = r.cell.toUpperCase();
    const at = hay.indexOf(id);
    if (at >= 0 && !/[A-Z0-9-]/.test(hay[at + id.length] ?? '') && !/[A-Z0-9-]/.test(hay[at - 1] ?? '')) return r.cell;
  }
  return null;
}

// ── (b) RUN-DOCTOR: overlap while implementing ───────────────────────────────────────────────────────────────────────

export interface OverlapAlert { readonly cell: string; readonly seat: string | null; readonly other: string; readonly lead: number | null; readonly files: string[]; readonly line: string }
/** Every in-flight record whose REAL files overlap an EARLIER in-flight record (a lower PR number · or one that has a PR while
 *  this one has none) → one line to this hand naming the PR that lands first · once per cell (the lead is never told to wait). */
export function doctorAlerts(rows: readonly HotRow[]): OverlapAlert[] {
  const recs = [...hotRecords(rows).values()].filter(open);
  const earlier = (b: HotRecord, a: HotRecord) => b.pr !== null && (a.pr === null || b.pr < a.pr);
  const out: OverlapAlert[] = [];
  for (const a of recs) {
    if (!a.actual || a.alerts.length) continue;
    const leads = recs.filter(b => b !== a && earlier(b, a) && a.actual!.some(f => filesOf(b).includes(f))).sort((x, y) => x.pr! - y.pr!);
    if (!leads.length) continue;
    const b = leads[0]!;
    const shared = a.actual.filter(f => leads.some(l => filesOf(l).includes(f)));
    const reg = shared.filter(f => a.registry.includes(f) || b.registry.includes(f));
    const line = `[런닥터 · 겹침] ${shared.join(' · ')} — ${reg.length ? '등록부는 추가만(기존 키 값 바꾸지 않기)' : '같은 줄을 고치면 재작업'} · ${leads.map(l => `#${l.pr}`).join(' · ')} 먼저 착지 예정 · 착지 전 origin/main 병합`;
    out.push({ cell: a.cell, seat: a.seat, other: b.cell, lead: b.pr, files: shared, line });
  }
  return out;
}
export const alertRow = (a: OverlapAlert, now: Date): HotRow => ({ at: now.toISOString(), kind: 'alert', cell: a.cell, ...(a.seat ? { seat: a.seat } : {}), other: a.other, lead: a.lead, files: a.files, line: a.line });

// ── (c) REVIEW-LOOP: smart-merge forecast ────────────────────────────────────────────────────────────────────────────

/** `merge(path, otherPr)` = the registry 3-way merge of this PR's file against the other in-flight PR's (kit/smart-merge
 *  mergeRegistry) → 'auto' | 'semantic' · null = unreadable (that pair is skipped). */
export function reviewForecast(rows: readonly HotRow[], pr: number, merge: (path: string, otherPr: number) => 'auto' | 'semantic' | null, now: Date):
  { row: HotRow; forecast: 'auto' | 'semantic'; finding: string | null } | null {
  const recs = [...hotRecords(rows).values()];
  const mine = recs.find(r => r.pr === pr);
  if (!mine) return null;
  const files = filesOf(mine);
  let semantic: string | null = null; let pairs = 0; let unread = 0;
  for (const o of recs) {
    // only the PRs that land first (lower number): the later PR is the one that reworks a clash
    if (o === mine || !open(o) || o.pr === null || o.pr >= pr) continue;
    for (const f of files.filter(x => filesOf(o).includes(x))) {
      const v = merge(f, o.pr);
      if (v === null) { unread++; continue; }
      pairs++;
      if (v === 'semantic' && !semantic) semantic = `smart-merge 예상: semantic — ${f} 의 같은 키를 #${o.pr} 와 다른 값으로 바꾼다 · 키를 바꾸거나 #${o.pr} 착지 뒤 그 값 위에서 고친다`;
    }
  }
  // nothing to compare → no forecast · only unreadable pairs → unknown (no forecast), never a guessed «auto»
  if (!files.length || (!pairs && unread)) return null;
  const forecast = semantic ? 'semantic' : 'auto';
  return { row: { at: now.toISOString(), kind: 'review', cell: mine.cell, pr, forecast, line: semantic ?? 'smart-merge 예상: auto' }, forecast, finding: semantic };
}

// ── (d) land: result ⊕ hit rate ──────────────────────────────────────────────────────────────────────────────────────

export function landRow(rows: readonly HotRow[], pr: number, result: 'auto-merged' | 'semantic-conflict' | 'landed', now: Date): HotRow | null {
  const rec = [...hotRecords(rows).values()].find(r => r.pr === pr);
  return rec ? { at: now.toISOString(), kind: 'land', cell: rec.cell, pr, result } : null;
}
export interface HitRate { readonly records: number; readonly fileHit: number | null; readonly forecastHit: number | null; readonly line: string }
/** predicted ∩ actual / actual (hot files) over records with both · forecast right (auto ↔ auto-merged · semantic ↔ semantic-conflict) / records with both. */
export function hitRate(rows: readonly HotRow[]): HitRate {
  const recs = [...hotRecords(rows).values()];
  let hit = 0; let all = 0; let fRight = 0; let fAll = 0;
  for (const r of recs) {
    if (r.actual && r.actual.length) { all += r.actual.length; hit += r.actual.filter(f => r.predicted.includes(f)).length; }
    // a forecast is judged once the record has an outcome: a semantic conflict, or it landed (clean or auto-merged)
    if (r.forecast && (r.semantic || r.closed)) { fAll++; if ((r.forecast === 'semantic') === r.semantic) fRight++; }
  }
  const fileHit = all ? hit / all : null; const forecastHit = fAll ? fRight / fAll : null;
  const pct = (x: number | null) => (x === null ? '모름' : `${Math.round(x * 100)}%`);
  return { records: recs.length, fileHit, forecastHit, line: `겹침 기록 ${recs.length} · 예측 파일 적중 ${pct(fileHit)}(${hit}/${all}) · smart-merge 예상 적중 ${pct(forecastHit)}(${fRight}/${fAll})` };
}
