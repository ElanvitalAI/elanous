// kit/work-pull/hand-switch-live — the local reads of the «손 전환 지연» KPI (hand-switch.ts): the PREGATE-GREEN receipts dir ·
// the open-PR snapshot FILE (author = branch prefix · draft · title) · the auto-park marks · cell-blocks.jsonl · the tails
// of the pull ledger (work-next.jsonl) and the fed facts (work events) · the fed snapshot's raised hands. No gh, no network.
// Each source fails open to «none»; the whole read failing → null (the situation reads «?»).
// 세 얼굴: 관측 = situation.json handSwitch · 판단 근거 = hand-switch.ts · 수복과 인계 = syncHandSwitchSlow (incident per hand).
import { closeSync, existsSync, openSync, readFileSync, readSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { readOpenPrSnapshotFile } from '../gh-governor/open-pr-snapshot.js';
import { datedLedgerFiles } from '../audit-ledger/dated.js';
import { prNamesCell } from '../../steward/space/cell-wait.js';
import { DEFAULT_RECEIPTS_DIR, readReceipts } from '../../steward/space/sources.js';
import { autoParkMarksPath, snapshotTargetOf } from './autopark-live.js';
import { handSwitch, type Claim, type Handoff, type HandSwitch, type PullRow } from './hand-switch.js';


/** The JSON rows of the last `maxBytes` of a JSONL file (the first, possibly torn, line dropped) · absent = []. */
export function readJsonlTail(path: string, maxBytes: number = 16 * 1024 * 1024): Record<string, unknown>[] {
  if (!existsSync(path)) return [];
  const size = statSync(path).size;
  const start = Math.max(0, size - maxBytes);
  const fd = openSync(path, 'r');
  let text: string;
  try { const buf = Buffer.alloc(size - start); readSync(fd, buf, 0, buf.length, start); text = buf.toString('utf8'); } finally { closeSync(fd); }
  const lines = text.split('\n');
  if (start > 0) lines.shift();
  const out: Record<string, unknown>[] = [];
  for (const line of lines) { if (!line) continue; try { const r = JSON.parse(line); if (r && typeof r === 'object') out.push(r as Record<string, unknown>); } catch { /* torn */ } }
  return out;
}

const ms = (v: unknown): number => (typeof v === 'string' ? Date.parse(v) : NaN);
const up = (s: string): string => s.trim().toUpperCase();

export interface HandSwitchSources {
  /** `prs` = the PRs asked about; a source may leave out the others */
  readonly receipts: (prs: { has(pr: number): boolean }) => readonly { pr: number; head12: string; status: string; atMs: number }[];
  readonly openPrs: () => readonly { number: number; branch: string; title: string; draft: boolean; head?: string | null }[];
  readonly autoParks: () => readonly Record<string, unknown>[];
  readonly blocks: () => readonly Record<string, unknown>[];
  readonly pulls: () => readonly Record<string, unknown>[];
  readonly facts: () => readonly Record<string, unknown>[];
  readonly raised: () => ReadonlySet<string>;
}



/** Build the KPI inputs from the sources (pure over the sources · each one fails open to none). */
/** `windowMs` = the DSP policy window (dsp agent.yaml hand_switch_window_h). */
export function handSwitchFrom(src: HandSwitchSources, nowMs: number, slowMin: number, windowMs: number): HandSwitch & { readonly unread: readonly string[] } {
  // A source that fails is named (never read as «none»): the situation shows it and no incident is resolved on it.
  const unread: string[] = [];
  const safe = <T>(name: string, f: () => T, d: T): T => { try { return f(); } catch { unread.push(name); return d; } };
  const since = nowMs - windowMs - 6 * 60 * 60_000; // claims before the window still close/anchor its first episodes
  const pullRows = safe('pulls', src.pulls, []);
  const claims: Claim[] = [];
  const pulls: PullRow[] = [];
  for (const r of pullRows) {
    const at = ms(r.at); if (!(at >= since) || typeof r.seat !== 'string') continue;
    if (r.outcome === 'claimed' && typeof r.cell === 'string') claims.push({ seat: up(r.seat), atMs: at, cell: r.cell });
    if (typeof r.outcome === 'string') pulls.push({ seat: up(r.seat), atMs: at, outcome: r.outcome, ...(typeof r.why === 'string' ? { why: r.why } : {}) });
  }
  for (const f of safe('facts', src.facts, [])) {
    const at = ms(f.ts);
    if (f.type === 'work' && f.state === 'claimed' && typeof f.seat === 'string' && typeof f.cell === 'string' && at >= since) claims.push({ seat: up(f.seat), atMs: at, cell: f.cell });
  }
  const hands = new Set(claims.map((c) => c.seat));
  const cellsOf = (seat: string): string[] => [...new Set(claims.filter((c) => c.seat === seat).map((c) => c.cell))];
  const handoffs: Handoff[] = [];
  // ① the PR's FIRST green receipt — the author = the branch prefix of a ready (non-draft) open PR.
  const prs = new Map(safe('openPrs', src.openPrs, []).filter((p) => !p.draft).map((p) => [p.number, p]));
  const firstGreen = new Map<number, number>();
  // Only receipts of the PR's CURRENT head (snapshot head · unknown head = none) — an old head's green is no hand-off of the new one.
  for (const r of safe('receipts', () => src.receipts(prs), [])) {
    const head = prs.get(r.pr)?.head;
    if (!/PASS/.test(r.status) || !(r.atMs > 0) || !head || head.slice(0, 12) !== r.head12) continue;
    firstGreen.set(r.pr, Math.min(firstGreen.get(r.pr) ?? Infinity, r.atMs));
  }
  for (const [n, atMs] of firstGreen) {
    const pr = prs.get(n); if (!pr || atMs < since) continue;
    const seat = up(pr.branch.split('/')[0] ?? '');
    if (!pr.branch.includes('/') || !hands.has(seat)) continue;
    handoffs.push({ seat, atMs, why: 'ready', ref: `#${n}`, cells: cellsOf(seat).filter((c) => prNamesCell(pr, c)) });
  }
  // ② the auto-park marks (the hand's own pull saw its cell parked: ready ⊕ green on the same head).
  for (const m of safe('autoParks', src.autoParks, [])) {
    const at = ms(m.readyAt) || ms(m.at);
    if (typeof m.seat === 'string' && typeof m.cell === 'string' && at >= since) handoffs.push({ seat: up(m.seat), atMs: at, why: 'ready', ref: `#${String(m.pr)}`, cells: [m.cell] });
  }
  // ③ `eln work block` rows (the hand parked its cell on another seat's answer).
  for (const b of safe('blocks', src.blocks, [])) {
    const at = ms(b.at);
    if (b.op === 'block' && typeof b.by === 'string' && typeof b.cell === 'string' && at >= since) handoffs.push({ seat: up(b.by), atMs: at, why: 'block', ref: b.cell, cells: [b.cell] });
  }
  let raised: ReadonlySet<string>;
  try { raised = src.raised(); } catch { raised = new Set<string>(); } // ✋ only sharpens the reason — never blocks resolution
  return { ...handSwitch({ nowMs, windowMs, slowMin, handoffs, claims, pulls, raised }), unread };
}

/** The live sources under `stateRoot` (fed snapshot dir for the raised hands · receipts dir from sources.ts). */
export function liveHandSwitchSources(stateRoot: string, opts: { receiptsDir?: string; snapshotDir?: string; ghTarget?: () => { cwd?: string; args: readonly string[] } } = {}): HandSwitchSources {
  return {
    receipts: prs => readReceipts(opts.receiptsDir ?? DEFAULT_RECEIPTS_DIR, Date.now(), prs),
    openPrs: () => {
      const target = opts.ghTarget?.() ?? (() => {
        const s = require('../../steward/space/sources.js') as typeof import('../../steward/space/sources.js');
        return s.resolveGhTarget(undefined, s.liveGhTargetDeps());
      })();
      const snap = readOpenPrSnapshotFile(stateRoot, snapshotTargetOf(target));
      if (!snap) throw new Error('open-PR snapshot file unreadable'); // unread, never «no PRs»
      return snap.prs
        .map((p) => ({ number: p.number, branch: p.headRefName ?? '', title: p.title ?? '', draft: p.isDraft !== false, head: typeof p.headRefOid === 'string' ? p.headRefOid : null }));
    },
    autoParks: () => readJsonlTail(autoParkMarksPath(stateRoot)),
    blocks: () => readJsonlTail(join(stateRoot, 'steward', 'cell-blocks.jsonl')),
    pulls: () => datedLedgerFiles(join(stateRoot, 'steward', 'work-next.jsonl')).flatMap(file => readJsonlTail(file)),
    facts: () => readJsonlTail(join(stateRoot, 'fed-state', 'facts.jsonl')),
    raised: () => {
      if (!opts.snapshotDir) return new Set<string>();
      const fed = JSON.parse(readFileSync(join(opts.snapshotDir, 'latest.json'), 'utf8')) as { handsRaised?: { blockedSeat?: unknown }[] };
      return new Set((fed.handsRaised ?? []).flatMap((h) => (typeof h.blockedSeat === 'string' ? [up(h.blockedSeat)] : [])));
    },
  };
}

export const HAND_SWITCH_KEY = 'hand-switch-slow';

/** Open / merge one incident per slow hand (owner = liaison-map event owner · DSP) and resolve the ones that switched. */
export function syncHandSwitchSlow(stateRoot: string, h: { readonly slow: readonly { readonly seat: string; readonly minutes: number; readonly reason?: string; readonly ref: string; readonly why?: string }[]; readonly unread?: readonly string[] } | null | undefined, now: Date): { opened: number; resolved: number } {
  const out = { opened: 0, resolved: 0 };
  if (!h) return out;
  try {
    const k = require('../incident/index.js') as typeof import('../incident/index.js');
    const live = require('../incident/live.js') as typeof import('../incident/live.js');
    const { loadLiaisonMap, eventOf } = require('../liaison/index.js') as typeof import('../liaison/index.js');
    const io = live.liveIncidentIo(stateRoot, live.msgStoreMail('THROUGHPUT'));
    if (!io) return out;
    const map = loadLiaisonMap();
    const slow = new Map(h.slow.map((e) => [`${HAND_SWITCH_KEY}:${e.seat}`, e]));
    for (const [key, e] of slow) {
      const owner = (map && eventOf(map, key)?.owner) || 'DSP';
      const r = k.raise(io, { key, owner, by: 'THROUGHPUT', severity: 'P1', detail: `손 전환 지연 ${e.seat} ${Math.round(e.minutes)}m — ${e.reason ?? '?'} (${e.why === 'ready' ? `PR ${e.ref} ready+영수` : `block ${e.ref}`} 뒤 claim 없음)` }, now);
      if (r.outcome === 'opened') out.opened++;
    }
    if (h.unread?.length) return out; // a source was unreadable: never resolve on missing facts
    for (const i of k.readIncidents(io)) {
      if (i.state === 'resolved' || !i.key.startsWith(`${HAND_SWITCH_KEY}:`) || slow.has(i.key)) continue;
      if (k.resolve(io, i.key, { by: 'THROUGHPUT', why: '손이 다음 칸을 claim 함(또는 창 밖)' }, now)) out.resolved++;
    }
  } catch { /* fail-open */ }
  return out;
}
