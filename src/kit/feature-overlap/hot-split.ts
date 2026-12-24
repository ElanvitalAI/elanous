// kit/feature-overlap/hot-split — HOT-FILE-SPLIT-FROM-OVERLAP: the same file hot on the overlap map day after day is a coupling
// smell → ONE file-split refactor cell (owner from policy.yaml · evidence = the window's overlap weight ⊕ the feature pairs).
//
// S: the map (index.ts) is recomputed every tick and stored nowhere — orchestrator.ts or kit/mail-route/digest.ts can carry
//    medium / strong pairs every day of a week and no one sees the pattern, only today's pairs.
// C: «record-only» (medium) was meant to feed the structural moves; the file-split refactor cell was one of them and never came.
// A: an append-only heat ledger on the feature-overlap state root (<stateRoot>/feature-overlap/hot-split.jsonl):
//      heat       per tick, per file: the sum of its medium/strong edge weights ⊕ the pairs (deduped per day: a day keeps its max)
//      registered the split cell this kit registered (cell · owner · window weight · days · pairs)
//      split      the split event (the cell went green, or an injected event) ⊕ the window weight before it
//      measured   one window after the split: the weight before / after → decreased or not
//    A file qualifies when, since its last split and inside window_days, its day weights sum ≥ min_weight_sum over ≥ min_days
//    days with ≥ min_pairs different feature pairs, and it has no open registration (one open split cell per file).
//
// 세 얼굴: 관측 = the ledger rows ⊕ the receipts (logs.db `feature-overlap.hot-split` · registered · judge-failed · write-failed ·
//          split · measured) / 판단 근거 = policy.yaml hot_file_split (window · levels · bounds · owner · priority) / 수복과 인계 =
//          the registered cell (owner TC · the board's door · `eln work next` picks it up) · a failure receipt (no row written).
// Pure except the ports: `hotSplitTick(io, policy, now)` does no I/O of its own (live.ts / the train manager fill the io).
import { createHash, randomUUID } from 'node:crypto';
import { appendFileSync, closeSync, existsSync, fstatSync, mkdirSync, openSync, readFileSync, readSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { gzipSync, gunzipSync } from 'node:zlib';
import { acquireTickLock } from '../tick-lock/index.js';
import { StringDecoder } from 'node:string_decoder';
import { basename, dirname, extname, join, posix } from 'node:path';
import { parse } from 'yaml';
import { OVERLAP_POLICY_PATH, type HotFileSplitPolicy, type OverlapMap } from './index.js';

/** logs.db category of every receipt. */
export const HOT_SPLIT_LOG = 'feature-overlap.hot-split';
export const HOT_SPLIT_CELL_PREFIX = 'HOT-FILE-SPLIT-';
export const HOT_SPLIT_GENERATOR = 'feature-overlap.hot-split';
/** The registered cell's synthetic E4 proof (principles-lint live-wait-done: a code cell closes on a test universe). */
export const HOT_SPLIT_PROOF_COMMAND = 'bun test src/kit/feature-overlap/hot-split.test.ts';
const DAY_MS = 86_400_000;

export type HotSplitRow =
  | { readonly kind: 'heat'; readonly at: string; readonly file: string; readonly weight: number; readonly pairs: readonly string[] }
  | { readonly kind: 'registered'; readonly at: string; readonly file: string; readonly cell: string; readonly owner: string; readonly weight: number; readonly days: number; readonly pairs: readonly string[] }
  | { readonly kind: 'split'; readonly at: string; readonly file: string; readonly cell: string | null; readonly before: number; readonly why: string }
  | { readonly kind: 'measured'; readonly at: string; readonly file: string; readonly cell: string | null; readonly before: number; readonly after: number; readonly decreased: boolean };

export const hotSplitLedgerPath = (stateRoot: string): string => join(stateRoot, 'feature-overlap', 'hot-split.jsonl');
/** Throws when the ledger exists and cannot be read (a judgment on a half-read ledger would be a guess). Bad lines are skipped. */
export function readHotSplitRows(stateRoot: string, window?: { nowMs: number; windowDays: number }): HotSplitRow[] {
  const p = hotSplitLedgerPath(stateRoot);
  if (!existsSync(p)) return [];
  // Stream instead of materializing the ledger as one enormous string. A second pass
  // keeps old heat for every split that still needs its after-window measurement.
  const fd = openSync(p, 'r');
  try {
    const size = fstatSync(fd).size;
    const scan = (visit: (row: HotSplitRow) => void) => {
      const decoder = new StringDecoder('utf8'); const buf = Buffer.alloc(64 * 1024); let tail = '', offset = 0;
      const line = (s: string) => {
        if (!s.trim()) return;
        let row: HotSplitRow | { kind: 'heat-fold'; data: string };
        try { row = JSON.parse(s); } catch { return; } // torn line
        if (row.kind === 'heat-fold') {
          const samples = JSON.parse(gunzipSync(Buffer.from(row.data, 'base64')).toString('utf8')) as HotSplitRow[];
          if (!Array.isArray(samples) || samples.some(r => r.kind !== 'heat')) throw new Error('invalid folded heat');
          for (const sample of samples) visit(sample);
        } else visit(row);
      };
      while (offset < size) {
        const n = readSync(fd, buf, 0, Math.min(buf.length, size - offset), offset);
        if (!n) throw new Error('hot split ledger truncated during read');
        offset += n;
        const parts = (tail + decoder.write(buf.subarray(0, n))).split('\n'); tail = parts.pop()!;
        for (const part of parts) line(part);
      }
      line(tail + decoder.end());
    };
    let from = window ? window.nowMs - window.windowDays * DAY_MS : Number.NEGATIVE_INFINITY;
    if (window) {
      const events: HotSplitRow[] = [];
      scan(r => { if (r.kind === 'split' || r.kind === 'measured') events.push(r); });
      for (const s of events) if (s.kind === 'split' && !events.some(m => m.kind === 'measured' && m.file === s.file && m.at >= s.at)) from = Math.min(from, Date.parse(s.at));
    }
    const rows: HotSplitRow[] = [];
    scan(r => { if (r.kind !== 'heat' || Date.parse(r.at) > from) rows.push(r); });
    return rows;
  } finally { closeSync(fd); }
}
export function appendHotSplitRow(stateRoot: string, row: HotSplitRow): void {
  const p = hotSplitLedgerPath(stateRoot);
  mkdirSync(dirname(p), { recursive: true });
  const lock = acquireTickLock(dirname(p), new Date(), { fileName: 'hot-split.lock' });
  if (lock.held) throw new Error('hot split ledger busy');
  try { appendFileSync(p, `${JSON.stringify(row)}\n`); } finally { lock.release(); }
}

/** Fold heat by file/day while retaining samples inside each row: window and split
 * boundaries can fall in the middle of a day, so a daily maximum alone is lossy. */
export function foldHotSplitLedger(stateRoot: string, limitBytes: number): boolean {
  const p = hotSplitLedgerPath(stateRoot);
  if (!existsSync(p) || statSync(p).size <= limitBytes) return false;
  const lock = acquireTickLock(dirname(p), new Date(), { fileName: 'hot-split.lock' });
  if (lock.held) return false;
  const temp = `${p}.${randomUUID()}.tmp`;
  try {
    const rows = readHotSplitRows(stateRoot);
    const groups = new Map<string, HotSplitRow[]>(); const events: HotSplitRow[] = [];
    for (const row of rows) {
      if (row.kind !== 'heat') { events.push(row); continue; }
      const key = JSON.stringify([row.file, row.at.slice(0, 10)]);
      const group = groups.get(key) ?? []; group.push(row); groups.set(key, group);
    }
    const lines = events.map(row => JSON.stringify(row));
    for (const [key, samples] of groups) {
      const [file, day] = JSON.parse(key) as string[];
      lines.push(JSON.stringify({ kind: 'heat-fold', file, day, data: gzipSync(JSON.stringify(samples)).toString('base64') }));
    }
    writeFileSync(temp, lines.map(line => line + '\n').join(''), { flag: 'wx', mode: 0o600 });
    renameSync(temp, p);
    return true;
  } finally {
    try { unlinkSync(temp); } catch { /* renamed or not created */ }
    lock.release();
  }
}

// ── heat (pure) ───────────────────────────────────────────────────────────────────────────────────────────────────────

const round3 = (x: number): number => Math.round(x * 1000) / 1000;
const dayOf = (at: string): string => at.slice(0, 10);

/** This map's heat per file: the sum of the weights of its `levels` edges ⊕ the pairs (`#12 × #34` · a cell id when no PR). */
export function fileHeat(map: Pick<OverlapMap, 'nodes' | 'edges'>, levels: HotFileSplitPolicy['levels']): Map<string, { weight: number; pairs: string[] }> {
  const label = (id: string): string => { const n = map.nodes.find(x => x.id === id); return n?.pr !== undefined ? `#${n.pr}` : n?.cell ? n.cell : id; };
  const out = new Map<string, { weight: number; pairs: string[] }>();
  for (const e of map.edges) {
    if (!levels.includes(e.level)) continue;
    const pair = [label(e.a), label(e.b)].sort().join(' × ');
    for (const f of new Set(e.files)) {
      const h = out.get(f) ?? { weight: 0, pairs: [] };
      h.weight += e.weight;
      if (!h.pairs.includes(pair)) h.pairs.push(pair);
      out.set(f, h);
    }
  }
  for (const h of out.values()) { h.weight = round3(h.weight); h.pairs.sort(); }
  return out;
}

/** The heat rows this tick adds — a file's row is skipped when the same day already holds a row at least as heavy with every pair. */
export function heatRows(rows: readonly HotSplitRow[], map: Pick<OverlapMap, 'nodes' | 'edges'>, policy: HotFileSplitPolicy, now: Date): HotSplitRow[] {
  const at = now.toISOString(); const day = dayOf(at);
  const today = byFile(rows.filter(r => r.kind === 'heat' && dayOf(r.at) === day));
  const out: HotSplitRow[] = [];
  for (const [file, h] of [...fileHeat(map, policy.levels)].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    // Pull requests sort before batches, so the pairs kept are the ones a reader can open.
    const pairs = h.pairs.slice(0, policy.maxPairs);
    const seen = today.get(file)?.some(r => r.kind === 'heat' && r.weight >= h.weight && pairs.every(p => r.pairs.includes(p)));
    if (!seen) out.push({ kind: 'heat', at, file, weight: h.weight, pairs });
  }
  return out;
}

export interface WindowHeat { readonly weight: number; readonly days: number; readonly pairs: readonly string[]; readonly byDay: Readonly<Record<string, number>> }
/** A file's heat in (fromMs, toMs]: day weight = the day's heaviest row · weight = Σ day weights · pairs = every pair seen. */
export function windowHeat(rows: readonly HotSplitRow[], file: string, fromMs: number, toMs: number): WindowHeat {
  const byDay: Record<string, number> = {}; const pairs = new Set<string>();
  for (const r of rows) {
    if (r.kind !== 'heat' || r.file !== file) continue;
    const t = Date.parse(r.at);
    if (!(t > fromMs && t <= toMs)) continue;
    const d = dayOf(r.at);
    byDay[d] = Math.max(byDay[d] ?? 0, r.weight);
    for (const p of r.pairs) pairs.add(p);
  }
  return { weight: round3(Object.values(byDay).reduce((s, w) => s + w, 0)), days: Object.keys(byDay).length, pairs: [...pairs].sort(), byDay };
}

/** The rows of each file. On 12-23 the ledger held 140,000 rows of thousands of files, and walking all of them once per file took 51 s: the flow
 *  council never finished its reading, and every train manager tick paid the same. */
function byFile(rows: readonly HotSplitRow[]): Map<string, HotSplitRow[]> {
  const out = new Map<string, HotSplitRow[]>();
  for (const r of rows) { const { file } = r; const of = out.get(file); if (of) of.push(r); else out.set(file, [r]); }
  return out;
}

const lastSplitMs = (rows: readonly HotSplitRow[], file: string): number =>
  rows.reduce((m, r) => (r.kind === 'split' && r.file === file ? Math.max(m, Date.parse(r.at)) : m), Number.NEGATIVE_INFINITY);
/** The open registrations: registered after the file's last split (one open split cell per file). */
export function openRegistrations(rows: readonly HotSplitRow[]): Array<Extract<HotSplitRow, { kind: 'registered' }>> {
  const splits = byFile(rows.filter(r => r.kind === 'split'));
  return rows.filter((r): r is Extract<HotSplitRow, { kind: 'registered' }> => r.kind === 'registered' && Date.parse(r.at) > lastSplitMs(splits.get(r.file) ?? [], r.file));
}

export interface HotSplitCandidate { readonly file: string; readonly heat: WindowHeat }
/** Files over the policy bounds now, heaviest first (at most max_cells_per_tick) · a file with an open registration is left out. */
export function hotSplitCandidates(rows: readonly HotSplitRow[], policy: HotFileSplitPolicy, nowMs: number): HotSplitCandidate[] {
  const open = new Set(openRegistrations(rows).map(r => r.file));
  return [...byFile(rows)].filter(([file, own]) => !open.has(file) && own.some(r => r.kind === 'heat'))
    .map(([file, own]) => ({ file, heat: windowHeat(own, file, Math.max(nowMs - policy.windowDays * DAY_MS, lastSplitMs(own, file)), nowMs) }))
    .filter(c => c.heat.weight >= policy.minWeightSum && c.heat.days >= policy.minDays && c.heat.pairs.length >= policy.minPairs)
    .sort((a, b) => b.heat.weight - a.heat.weight || (a.file < b.file ? -1 : 1))
    .slice(0, policy.maxCellsPerTick);
}

// ── the cell ──────────────────────────────────────────────────────────────────────────────────────────────────────────

/** The cell id of a file's split: readable stem ⊕ a path hash (two digest.ts in different dirs stay apart) ⊕ the round. */
export function hotSplitCellId(file: string, round = 1): string {
  const stem = basename(file, extname(file)).toUpperCase().replace(/[^A-Z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24) || 'FILE';
  const hash = createHash('sha256').update(file).digest('hex').slice(0, 6).toUpperCase();
  return `${HOT_SPLIT_CELL_PREFIX}${stem}-${hash}${round > 1 ? `-R${round}` : ''}`;
}

/** The board cell (the shape of release-loop ChecklistAddInput · the live io hands it to checklist addItem). */
export interface HotSplitCell {
  readonly id: string; readonly title: string; readonly owner: string; readonly priority: 'P0' | 'P1' | 'P2'; readonly dispatchKind: 'code';
  readonly body: string; readonly doneCriterion: string; readonly doneProof: { readonly universe: 'test'; readonly command: string }; readonly source: string;
  readonly origin: { readonly by: 'generator'; readonly generator: string; readonly purpose: 'work' };
}
export function hotSplitCell(rows: readonly HotSplitRow[], c: HotSplitCandidate, policy: HotFileSplitPolicy): HotSplitCell {
  const round = rows.filter(r => r.kind === 'registered' && r.file === c.file).length + 1;
  const w = c.heat.weight.toFixed(2);
  return {
    id: hotSplitCellId(c.file, round),
    title: `핫파일 분리 리팩터 — ${c.file} (${policy.windowDays}일 겹침 무게 ${w} · ${c.heat.days}일 · 기능 쌍 ${c.heat.pairs.length})`,
    owner: policy.owner, priority: policy.priority, dispatchKind: 'code',
    body: [`결합 냄새: 겹침 지도가 ${c.file} 를 ${policy.windowDays}일 중 ${c.heat.days}일 뜨겁게 봤다(강·중 겹침 무게 합 ${w} ≥ ${policy.minWeightSum}).`,
      `일별 무게: ${Object.entries(c.heat.byDay).sort().map(([d, x]) => `${d} ${x.toFixed(2)}`).join(' · ')}`,
      `겹친 기능 쌍: ${c.heat.pairs.join(' · ')}`,
      '할 일: 이 파일을 기능별 파일(또는 등록부형)로 나눠 서로 다른 기능이 같은 파일을 고치지 않게 한다. 칸이 green 이 되면 분리 사건으로 기록되고 한 창 뒤 무게 before→after 영수가 남는다.'].join('\n'),
    doneCriterion: `${c.file} 를 책임 단위 모듈 둘 이상으로 분리(동작 불변)하고 테스트와 구조 영수(줄 수 · 참조 그래프 · 순환 0)로 증명한다 — 겹침 무게 before→after는 분리 후 한 창 뒤 별도 측정`,
    doneProof: { universe: 'test', command: HOT_SPLIT_PROOF_COMMAND },
    source: `[auto:${HOT_SPLIT_GENERATOR}] ${c.file} · ${policy.windowDays}d weight ${w} · days ${c.heat.days} · pairs ${c.heat.pairs.join(', ')}`,
    origin: { by: 'generator', generator: HOT_SPLIT_GENERATOR, purpose: 'work' },
  };
}

// ── the tick ──────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface HotSplitIo {
  /** this tick's overlap map — throws = unreadable (→ a «registration judgment failed» receipt, nothing written) */
  readMap(): Pick<OverlapMap, 'nodes' | 'edges'>;
  /** the heat ledger — throws = unreadable */
  readRows(): HotSplitRow[];
  append(row: HotSplitRow): void;
  /** the board's cell door — throws = the registry write failed (→ a failure receipt · no registered row) */
  addCell(cell: HotSplitCell): void;
  /** the split event of a registered cell: true = done (green) · false / null = not yet / unknown. Absent = injected splits only. */
  cellDone?(cell: string): boolean | null;
  /** one logs.db event per receipt (debug.log(HOT_SPLIT_LOG, event, data)) — never throws into the tick */
  log(event: string, data: Readonly<Record<string, unknown>>): void;
}
export type HotSplitEvent = 'registered' | 'judge-failed' | 'write-failed' | 'split' | 'measured' | 'none';
export interface HotSplitReceipt {
  readonly event: HotSplitEvent; readonly at: string; readonly ok: boolean; readonly line: string;
  readonly file?: string; readonly cell?: string | null; readonly owner?: string;
  readonly weight?: number; readonly days?: number; readonly pairs?: readonly string[];
  readonly before?: number; readonly after?: number; readonly decreased?: boolean; readonly reason?: string;
}
const msg = (e: unknown): string => (e instanceof Error ? e.message : String(e));

function emit(io: HotSplitIo, r: HotSplitReceipt): HotSplitReceipt {
  if (r.event !== 'none') { try { io.log(r.event, { ...r }); } catch { /* observation never breaks the tick */ } }
  return r;
}

/** A split event on `file` (the registered cell went green · or injected): the window weight before it is kept on the row. */
export function hotSplitEvent(io: Pick<HotSplitIo, 'readRows' | 'append' | 'log'>, policy: HotFileSplitPolicy, file: string, now: Date, why: string, rows = io.readRows()): HotSplitReceipt {
  const at = now.toISOString(); const nowMs = now.getTime();
  const reg = openRegistrations(rows).find(r => r.file === file) ?? null;
  const before = windowHeat(rows, file, Math.max(nowMs - policy.windowDays * DAY_MS, lastSplitMs(rows, file)), nowMs).weight;
  try { io.append({ kind: 'split', at, file, cell: reg?.cell ?? null, before, why }); }
  catch (e) { return emit(io as HotSplitIo, { event: 'write-failed', at, ok: false, file, cell: reg?.cell ?? null, reason: `split row: ${msg(e)}`, line: `분리 사건 기록 실패 ${file} — ${msg(e)}` }); }
  return emit(io as HotSplitIo, { event: 'split', at, ok: true, file, cell: reg?.cell ?? null, before, after: 0,
    line: `분리 사건 ${file}${reg ? ` (칸 ${reg.cell})` : ''} — 분리 전 ${policy.windowDays}일 겹침 무게 ${before.toFixed(2)} · ${policy.windowDays}일 뒤 after 를 잰다(${why})` });
}

/**
 * One tick: record this map's heat · turn a done split cell into a split event · measure splits one window old · register the
 * files over the bounds. Every failure is a receipt; a failed judgment writes nothing, a failed cell write leaves no row.
 */
export function hotSplitTick(io: HotSplitIo, policy: HotFileSplitPolicy, now: Date): HotSplitReceipt[] {
  const at = now.toISOString(); const nowMs = now.getTime();
  let rows: HotSplitRow[];
  try {
    const map = io.readMap();
    rows = io.readRows();
    const add = heatRows(rows, map, policy, now);
    for (const r of add) io.append(r);
    rows = [...rows, ...add];
  } catch (e) {
    return [emit(io, { event: 'judge-failed', at, ok: false, reason: msg(e), line: `핫파일 분리 등록 판단 실패 — 겹침 지도/원장을 못 읽었다: ${msg(e)} (아무것도 쓰지 않음 · 다음 틱에 다시)` })];
  }
  const out: HotSplitReceipt[] = [];
  // the split event of a registered cell that went green
  if (io.cellDone) for (const reg of openRegistrations(rows)) {
    let done: boolean | null = null;
    try { done = io.cellDone(reg.cell); } catch { done = null; }
    if (done !== true) continue;
    const r = hotSplitEvent(io, policy, reg.file, now, `칸 ${reg.cell} green`, rows);
    out.push(r);
    if (r.ok) rows = [...rows, { kind: 'split', at, file: reg.file, cell: reg.cell, before: r.before ?? 0, why: `칸 ${reg.cell} green` }];
  }
  // one window after a split: before / after
  for (const s of rows) {
    if (s.kind !== 'split') continue;
    const sMs = Date.parse(s.at);
    if (nowMs - sMs < policy.windowDays * DAY_MS) continue;
    if (rows.some(m => m.kind === 'measured' && m.file === s.file && m.at >= s.at)) continue;
    const after = windowHeat(rows, s.file, sMs, sMs + policy.windowDays * DAY_MS).weight;
    const row: HotSplitRow = { kind: 'measured', at, file: s.file, cell: s.cell, before: s.before, after, decreased: after < s.before };
    try { io.append(row); rows = [...rows, row]; }
    catch (e) { out.push(emit(io, { event: 'write-failed', at, ok: false, file: s.file, cell: s.cell, reason: `measured row: ${msg(e)}`, line: `분리 측정 기록 실패 ${s.file} — ${msg(e)}` })); continue; }
    out.push(emit(io, { event: 'measured', at, ok: true, file: s.file, cell: s.cell, before: s.before, after, decreased: after < s.before,
      line: `분리 효과 ${s.file} — ${policy.windowDays}일 겹침 무게 ${s.before.toFixed(2)} → ${after.toFixed(2)} (${after < s.before ? '감소' : '줄지 않음 — 분리가 결합을 못 풀었다'})` }));
  }
  // registration
  const cands = hotSplitCandidates(rows, policy, nowMs);
  for (const c of cands) {
    const cell = hotSplitCell(rows, c, policy);
    try { io.addCell(cell); }
    catch (e) {
      out.push(emit(io, { event: 'write-failed', at, ok: false, file: c.file, cell: cell.id, weight: c.heat.weight, days: c.heat.days, pairs: c.heat.pairs, reason: msg(e),
        line: `핫파일 분리 칸 등록 실패 ${cell.id} (${c.file}) — ${msg(e)} · 등록 행 없음 · 다음 틱에 다시` }));
      continue;
    }
    const row: HotSplitRow = { kind: 'registered', at, file: c.file, cell: cell.id, owner: cell.owner, weight: c.heat.weight, days: c.heat.days, pairs: c.heat.pairs };
    try { io.append(row); rows = [...rows, row]; }
    catch (e) { out.push(emit(io, { event: 'write-failed', at, ok: false, file: c.file, cell: cell.id, reason: `registered row: ${msg(e)}`, line: `칸 ${cell.id} 은 등록됐으나 원장 행 기록 실패 — ${msg(e)}` })); continue; }
    out.push(emit(io, { event: 'registered', at, ok: true, file: c.file, cell: cell.id, owner: cell.owner, weight: c.heat.weight, days: c.heat.days, pairs: c.heat.pairs,
      line: `핫파일 분리 칸 ${cell.id} 등록 → ${cell.owner} · ${c.file} · ${policy.windowDays}일 겹침 무게 ${c.heat.weight.toFixed(2)} (${c.heat.days}일) · 쌍 ${c.heat.pairs.join(' · ')}` }));
  }
  if (!out.length) out.push(emit(io, { event: 'none', at, ok: true, reason: rows.some(r => r.kind === 'heat') ? 'under-threshold' : 'no-overlap', line: '핫파일 분리 후보 없음' }));
  return out;
}

// ── the structure receipt (the split cell's done criterion: lines · reference graph · cycles 0) ──────────────────────────

export interface SplitReceiptPolicy { readonly minModules: number }
/** policy.yaml split_receipt — no default: a missing or bad min_modules throws. */
export function parseSplitReceiptPolicy(text: string): SplitReceiptPolicy {
  const y = parse(text) as { split_receipt?: { min_modules?: unknown } } | null;
  const n = y?.split_receipt?.min_modules;
  if (typeof n !== 'number' || !Number.isInteger(n) || n < 1) throw new Error('feature-overlap policy: split_receipt.min_modules must be a whole number ≥ 1');
  return { minModules: n };
}
export function loadSplitReceiptPolicy(path = OVERLAP_POLICY_PATH): SplitReceiptPolicy { return parseSplitReceiptPolicy(readFileSync(path, 'utf8')); }

export interface SplitModule { readonly path: string; readonly text: string }
export interface SplitStructureReceipt {
  readonly ok: boolean; readonly line: string; readonly reason: string | null;
  readonly modules: ReadonlyArray<{ readonly path: string; readonly lines: number }>;
  /** [from, to] — only edges between the given modules (packages and outside files are not part of the split's graph) */
  readonly edges: ReadonlyArray<readonly [string, string]>;
  /** each strongly connected group of ≥ 2 modules (or a self-import), members sorted */
  readonly cycles: ReadonlyArray<readonly string[]>;
}
const IMPORT_RE = /(?:^|\n)\s*(?:import|export)\b[^'"`;]*?from\s*['"]([^'"]+)['"]|(?:^|\n)\s*import\s*['"]([^'"]+)['"]/g;
const lineCount = (t: string): number => (t === '' ? 0 : t.split('\n').length - (t.endsWith('\n') ? 1 : 0));

/** Pure: the structure of a split (the files' texts in, the receipt out) — ok = ≥ min_modules modules and no cycle. */
export function splitStructureReceipt(mods: readonly SplitModule[], policy: SplitReceiptPolicy): SplitStructureReceipt {
  const paths = mods.map(m => posix.normalize(m.path));
  const known = new Set(paths);
  const resolve = (from: string, spec: string): string | null => {
    if (!spec.startsWith('.')) return null;
    const raw = posix.join(posix.dirname(from), spec);
    const stem = raw.replace(/\.(?:js|mjs|cjs|ts|tsx)$/, '');
    return [raw, `${stem}.ts`, `${stem}.tsx`, `${raw}/index.ts`].find(c => known.has(c)) ?? null;
  };
  const edges: Array<[string, string]> = [];
  const seen = new Set<string>();
  mods.forEach((m, i) => {
    for (const hit of m.text.matchAll(IMPORT_RE)) {
      const to = resolve(paths[i]!, hit[1] ?? hit[2] ?? '');
      const key = `${paths[i]}\u0000${to}`;
      if (to && !seen.has(key)) { seen.add(key); edges.push([paths[i]!, to]); }
    }
  });
  // Tarjan: a cycle = a strongly connected group of ≥ 2 · or a module importing itself
  const out = new Map(paths.map(p => [p, edges.filter(([f]) => f === p).map(([, t]) => t)]));
  const index = new Map<string, number>(); const low = new Map<string, number>(); const stack: string[] = []; const on = new Set<string>();
  const cycles: string[][] = []; let next = 0;
  const visit = (v: string): void => {
    index.set(v, next); low.set(v, next); next += 1; stack.push(v); on.add(v);
    for (const w of out.get(v) ?? []) {
      if (!index.has(w)) { visit(w); low.set(v, Math.min(low.get(v)!, low.get(w)!)); }
      else if (on.has(w)) low.set(v, Math.min(low.get(v)!, index.get(w)!));
    }
    if (low.get(v) === index.get(v)) {
      const group: string[] = [];
      for (let w = stack.pop()!; ; w = stack.pop()!) { on.delete(w); group.push(w); if (w === v) break; }
      if (group.length > 1 || (out.get(v) ?? []).includes(v)) cycles.push(group.sort());
    }
  };
  for (const p of paths) if (!index.has(p)) visit(p);
  const modules = mods.map((m, i) => ({ path: paths[i]!, lines: lineCount(m.text) }));
  const reasons = [
    ...(modules.length < policy.minModules ? [`모듈 ${modules.length} < ${policy.minModules}`] : []),
    ...(cycles.length ? [`순환 ${cycles.length}: ${cycles.map(c => c.join(' ↔ ')).join(' · ')}`] : []),
  ];
  const ok = reasons.length === 0;
  return { ok, reason: ok ? null : reasons.join(' · '), modules, edges, cycles,
    line: `구조 영수 ${ok ? 'ok' : 'NOT ok'} — 모듈 ${modules.length} (${modules.map(m => `${m.path} ${m.lines}줄`).join(' · ')}) · 참조 ${edges.length} · 순환 ${cycles.length}${ok ? '' : ` — ${reasons.join(' · ')}`}` };
}
