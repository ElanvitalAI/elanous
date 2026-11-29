// FED-OBSERVE — `eln fed snapshot [--json] [--anomalies]` and `eln fed chatlog [...]` (see snapshot.ts · chatlog.ts).
// Every snapshot is saved (rotating) next to the fed-state ledger: `<state>/fed-state/snapshots/` — `latest.json` is what
// OP's pulse digest and the board read; the timestamped files keep the last SNAPSHOT_KEEP for «what was it at 23:10».
import { readWaitingPolicy, syncWaitingCases, WAITING_CASE_DOMAIN, type WaitingFinding } from '../fed-state/waiting-missing.js';
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { fedCandidates, ledgerRowOf, parseTopBlockerPolicy, rankTopBlocker, topBlockerKpi, topBlockerKpiLine, topBlockerLine, type ThroughputVerdictRow, type TopLedgerRow } from '../kit/top-blocker/index.js';
import { openBlocksLine } from '../fed-state/block-clock.js';
import { lensPolicyPath } from '../op-world/world-lens.js';
import { dirname, join } from 'node:path';
import { debug } from '../debug/log.js';
import { fedStatePath } from '../fed-state/ledger.js';
import { parseWindow } from '../fed-state/kpi.js';
import { ANOMALY_MAX_CHARS, buildFedSnapshot, formatAnomalies, formatSnapshot, type FedSnapshot, type FedSources } from './snapshot.js';
import { buildChatlog, DEFAULT_CLIP, formatChatlog, type ChatlogQuery, type MailRow, type OutcomeFacts, type SeatSession } from './chatlog.js';

// 출처: a 5-minute pulse cadence × 8 h of night watch.
export const SNAPSHOT_KEEP = 96;

export function snapshotDir(root?: string): string { return join(dirname(fedStatePath(root)), 'snapshots'); }

/** Write `latest.json` (atomic) and one timestamped file; prune to the newest `keep`. Fail-open (returns false). */
export function saveSnapshot(s: FedSnapshot, dir: string = snapshotDir(), keep = SNAPSHOT_KEEP): boolean {
  try {
    mkdirSync(dir, { recursive: true });
    const text = `${JSON.stringify(s)}\n`;
    const stamp = s.at.replace(/[:.]/g, '-');
    writeFileSync(join(dir, `snap-${stamp}.json`), text);
    const tmp = join(dir, `latest.json.${process.pid}.tmp`);
    writeFileSync(tmp, text); renameSync(tmp, join(dir, 'latest.json'));
    const files = readdirSync(dir).filter(f => /^snap-.*\.json$/.test(f)).sort();
    for (const f of files.slice(0, Math.max(0, files.length - keep))) { try { unlinkSync(join(dir, f)); } catch { /* raced */ } }
    return true;
  } catch { return false; }
}

export function readLatestSnapshot(dir: string = snapshotDir()): FedSnapshot | null {
  try {
    const p = join(dir, 'latest.json');
    return existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) as FedSnapshot : null;
  } catch { return null; }
}

/** OP pulse digest: the latest snapshot's anomaly block (≤ maxChars), or null when there is none or it is older than
 *  `maxAgeMs` (then `stale` is true so the caller can refresh it in the background). Never throws. */
export function latestAnomalyBlock(opts: { now?: number; maxAgeMs?: number; maxChars?: number; dir?: string } = {}): { text: string | null; stale: boolean } {
  const now = opts.now ?? Date.now();
  const s = readLatestSnapshot(opts.dir);
  if (!s) return { text: null, stale: true };
  const age = now - Date.parse(s.at);
  if (!Number.isFinite(age) || age > (opts.maxAgeMs ?? 20 * 60_000)) return { text: null, stale: true };
  const text = formatAnomalies(s, opts.maxChars ?? ANOMALY_MAX_CHARS);
  return { text: text || null, stale: age > 10 * 60_000 };
}

export interface SnapshotCliDeps {
  readonly collect?: (now: Date) => Promise<{ sources: FedSources }>;
  readonly save?: (s: FedSnapshot) => boolean;
  readonly now?: () => Date;
  readonly out?: (line: string) => void;
  readonly err?: (line: string) => void;
  /** MAIL-DEAD-ADDRESS-GUARD ② — sync waiting-on-missing-party findings into the case ledger (default: live, on a saved run). */
  readonly syncWaitingCases?: (findings: readonly WaitingFinding[], now: Date) => void;
  /** WORK-BLOCK-CLOCK — the open-block clock sweep (default: live, on a saved run). */
  readonly syncBlockClock?: (now: Date) => unknown;
  /** OP-TURN-STATE-FIRST — rank the one top blocker of this run (default: live on a saved run · none under test). */
  readonly topBlocker?: ((snap: FedSnapshot, results: Readonly<Record<string, string | null>>, now: Date) => Pick<FedSnapshot, 'top' | 'topKpi'>) | null;
}

// ── OP-TURN-STATE-FIRST — the one top blocker (kit/top-blocker · graphs/policies/op-world.yaml top_blocker) ─────────

export const topBlockerLedgerPath = (root?: string): string => join(dirname(fedStatePath(root)), 'top-blocker.jsonl');

function readJsonlRows<T>(path: string, tailBytes?: number): T[] {
  try {
    if (!existsSync(path)) return [];
    let text = readFileSync(path, 'utf8');
    if (tailBytes && text.length > tailBytes) text = text.slice(text.length - tailBytes).replace(/^[^\n]*\n/u, '');
    return text.split('\n').filter(Boolean).flatMap(l => { try { return [JSON.parse(l) as T]; } catch { return []; } });
  } catch { return []; }
}

/** Pure: the snapshot's top-blocker lines (the line every overview tool prints first · ⊕ the KPI line). [] = none saved. */
export function topBlockerLinesOf(s: Pick<FedSnapshot, 'at' | 'top' | 'topKpi'> | null, now: Date, staleMin: number, tzOffsetMin: number = -now.getTimezoneOffset()): string[] {
  if (!s?.top) return [];
  const age = (now.getTime() - Date.parse(s.at)) / 60_000;
  const stale = Number.isFinite(age) && age > staleMin ? ` ⚠ stale snapshot (${Math.round(age)}m old — eln fed snapshot)` : '';
  return [`${topBlockerLine(s.top, tzOffsetMin)}${stale}`, ...(s.topKpi ? [topBlockerKpiLine(s.topKpi)] : [])];
}

/** The saved snapshot's top-blocker lines (latest.json) — what op world · fed kpi · fed analyze · pulse next print first. */
export function savedTopBlockerLines(opts: { now?: Date; dir?: string; policyText?: string } = {}): string[] {
  const now = opts.now ?? new Date();
  const policy = parseTopBlockerPolicy(opts.policyText ?? readPolicyText());
  return topBlockerLinesOf(readLatestSnapshot(opts.dir), now, policy.snapshotStaleMin);
}

function readPolicyText(): string {
  try { return readFileSync(lensPolicyPath(), 'utf8'); } catch { return ''; }
}

/** Live: rank from this run's snapshot ⊕ the pulse's last throughput verdict ⊕ the handler results; append the episode
 *  ledger (pruned to ledger_keep) and compute the KPI. Fail-soft: null fields on any fault. */
export function liveTopBlocker(snap: FedSnapshot, results: Readonly<Record<string, string | null>>, now: Date, roots: { fedRoot?: string; instanceRoot?: string; policyText?: string } = {}): Pick<FedSnapshot, 'top' | 'topKpi'> {
  try {
    const policy = parseTopBlockerPolicy(roots.policyText ?? readPolicyText());
    let instanceRoot = roots.instanceRoot;
    if (!instanceRoot) {
      try { instanceRoot = (require('../instance/resolve.js') as typeof import('../instance/resolve.js')).effectiveInstanceRoot(); } catch { instanceRoot = undefined; }
    }
    const tp = instanceRoot ? readJsonlRows<ThroughputVerdictRow>(join(instanceRoot, 'loops', 'throughput-controller.jsonl'), 512 * 1024).filter(r => typeof r.verdict === 'string').at(-1) ?? null : null;
    const ledger = topBlockerLedgerPath(roots.fedRoot);
    const rows = readJsonlRows<TopLedgerRow>(ledger);
    const ob = snap.openBlocks ?? null;
    const top = rankTopBlocker(fedCandidates({ anomalies: snap.anomalies, openBlocks: ob && ob.total > 0 ? { total: ob.total, byOn: ob.byOn, line: openBlocksLine(ob) } : null, throughput: tp, results }, policy, now), policy, rows, now);
    const next = [...rows, ledgerRowOf(top)];
    mkdirSync(dirname(ledger), { recursive: true });
    if (Number.isFinite(policy.ledgerKeep) && next.length > policy.ledgerKeep) {
      const tmp = `${ledger}.${process.pid}.tmp`;
      writeFileSync(tmp, next.slice(-policy.ledgerKeep).map(r => JSON.stringify(r)).join('\n') + '\n'); renameSync(tmp, ledger);
    } else appendFileSync(ledger, `${JSON.stringify(ledgerRowOf(top))}\n`);
    const kpi = Number.isFinite(policy.kpiWindowH) ? topBlockerKpi(next, now, policy.kpiWindowH) : null;
    debug.log('fed.observe', 'top-blocker', { kind: top.kind, route: top.route, handler: top.handler, count: top.count, candidates: top.candidates, kpiClosed: kpi?.closed ?? null, kpiAuto: kpi?.closedAuto ?? null });
    return { top, topKpi: kpi };
  } catch (e) {
    debug.log('fed.observe', 'top-blocker-failed', { error: e instanceof Error ? e.message : String(e) }, { level: 'warn' });
    return { top: null, topKpi: null };
  }
}

/** The live case sync: case ledger under the state root · owner = the waiter's coordinator (federation ladder) · mail via the
 *  msg store (idempotent by provenance key). Fail-soft: the anomaly is already in the snapshot. */
export function liveSyncWaitingCases(findings: readonly WaitingFinding[], now: Date): void {
  if (process.env.BUN_TEST !== undefined || process.env.NODE_ENV === 'test') return; // a test never writes the live ledgers
  try {
    /* eslint-disable @typescript-eslint/no-require-imports */
    const { elanousStateRoot } = require('../autopilot/state-paths.js') as typeof import('../autopilot/state-paths.js');
    const { liveHandParentOf } = require('../kit/mail-route/hand-cells.js') as typeof import('../kit/mail-route/hand-cells.js');
    const { MsgStore } = require('../msg/msg-store.js') as typeof import('../msg/msg-store.js');
    /* eslint-enable @typescript-eslint/no-require-imports */
    const parentOf = liveHandParentOf();
    const policy = readWaitingPolicy();
    const store = new MsgStore();
    try {
      syncWaitingCases(findings, { stateRoot: elanousStateRoot(), now, policy, coordinatorOf: (seat) => parentOf?.(seat) ?? null,
        post: (key, to, body) => { try { return store.appendWithProvenance({ from: policy.sender, to, kind: 'alert', intent: 'alert', body, refs: [`case:${WAITING_CASE_DOMAIN}`] }, key).id; } catch { return null; } } });
    } finally { store.close(); }
  } catch (e) { debug.log('fed.observe', 'waiting-cases-failed', { error: e instanceof Error ? e.message : String(e) }, { level: 'warn' }); }
}

export async function runFedSnapshotCli(opts: { json?: boolean; anomalies?: boolean; save?: boolean; quiet?: boolean; all?: boolean }, deps: SnapshotCliDeps = {}): Promise<number> {
  const out = deps.out ?? ((l: string) => process.stdout.write(`${l}\n`));
  const now = (deps.now ?? (() => new Date()))();
  const collect = deps.collect ?? (async (n: Date) => (await import('./sources-live.js')).collectFedSources(n));
  const started = Date.now();
  const { sources } = await collect(now);
  let snap = buildFedSnapshot(sources);
  // The handlers run first (they are the prescriptions), then the top blocker reads their results, then the snapshot is saved
  // with it — so every overview tool reads one line from one latest.json (OP-TURN-STATE-FIRST).
  const results: Record<string, string | null> = {};
  if (opts.save !== false) {
    const findings = snap.waitingMissing ?? [];
    try {
      (deps.syncWaitingCases ?? liveSyncWaitingCases)(findings, now);
      results['waiting-cases'] = findings.length ? `${findings.length} case(s) synced to the waiter's coordinator (SLA → OP)` : null;
    } catch (e) { debug.log('fed.observe', 'waiting-cases-failed', { error: e instanceof Error ? e.message : String(e) }, { level: 'warn' }); }
  }
  // WORK-BLOCK-CLOCK — the unanswered-block sweep (case → climb → release) rides the same saved run (fail-soft).
  if (opts.save !== false) {
    try {
      const r = (deps.syncBlockClock ?? (await import('../fed-state/block-clock.js')).liveSyncBlockClock)(now) as { opened?: unknown[]; escalated?: unknown[]; released?: unknown[]; resolved?: unknown[] } | null | undefined;
      const len = (x: unknown[] | undefined) => (Array.isArray(x) ? x.length : 0);
      results['block-clock'] = r && typeof r === 'object' ? `sweep opened ${len(r.opened)} · escalated ${len(r.escalated)} · released ${len(r.released)} · resolved ${len(r.resolved)} (work-pull.yaml block.clock)` : null;
    }
    catch (e) { debug.log('fed.observe', 'block-clock-failed', { error: e instanceof Error ? e.message : String(e) }, { level: 'warn' }); }
  }
  const underTest = process.env.BUN_TEST !== undefined || process.env.NODE_ENV === 'test';
  const rank = deps.topBlocker === undefined ? (opts.save !== false && !underTest ? liveTopBlocker : null) : deps.topBlocker;
  if (rank) snap = { ...snap, ...rank(snap, results, now) };
  const saved = opts.save === false ? false : (deps.save ?? saveSnapshot)(snap);
  debug.log('fed.observe', 'snapshot', { seats: snap.seats.length, anomalies: snap.anomalies.length, red: snap.anomalies.filter(a => a.severity === 'red').length,
    unmeasured: snap.unmeasured, saved, ms: Date.now() - started });
  // A save failure is visible (stderr, even with --quiet) and in --json; the printed snapshot still goes out.
  if (opts.save !== false && !saved) (deps.err ?? ((l: string) => process.stderr.write(`${l}\n`)))(`fed snapshot: not saved to ${snapshotDir()} (write failed) — the pulse digest keeps the previous snapshot`);
  if (opts.quiet) return 0;
  if (opts.anomalies) {
    if (opts.json) out(JSON.stringify({ at: snap.at, saved, anomalies: snap.anomalies, unmeasured: snap.unmeasured }));
    else out(formatAnomalies(snap) || `[fed snapshot ${snap.at}] no anomalies${snap.unmeasured.length ? ` (unmeasured: ${snap.unmeasured.join(' · ')})` : ''}`);
    return 0;
  }
  const head = snap.top ? `${topBlockerLinesOf(snap, now, Number.POSITIVE_INFINITY).join('\n')}\n` : '';
  out(opts.json ? JSON.stringify({ ...snap, saved }) : `${head}${formatSnapshot(snap, { all: opts.all === true })}`);
  return 0;
}

export interface ChatlogCliOpts { since?: string; turns?: string; seat?: string; grep?: string; json?: boolean; clip?: string; mail?: boolean; maxBytes?: string }
export interface ChatlogCliDeps {
  readonly collect?: (input: { now: Date; sinceMs: number; maxBytes: number }) => Promise<{ sessions: SeatSession[]; mails: MailRow[]; facts: OutcomeFacts; unmeasured: string[] }>;
  readonly now?: () => Date;
  readonly out?: (line: string) => void;
  readonly err?: (line: string) => void;
}

const wholeNumber = (v: string | undefined, name: string): number | null => {
  if (v === undefined) return null;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 0) throw new Error(`--${name} must be a whole number ≥ 0 (got ${v})`);
  return n;
};

export async function runFedChatlogCli(opts: ChatlogCliOpts, deps: ChatlogCliDeps = {}): Promise<number> {
  const out = deps.out ?? ((l: string) => process.stdout.write(`${l}\n`));
  const err = deps.err ?? ((l: string) => process.stderr.write(`${l}\n`));
  const now = (deps.now ?? (() => new Date()))();
  let q: ChatlogQuery; let maxBytes: number;
  try {
    const turns = wholeNumber(opts.turns, 'turns');
    const sinceWin = opts.since ? parseWindow(opts.since) : turns === null ? parseWindow('30m') : null;
    const clip = wholeNumber(opts.clip, 'clip') ?? DEFAULT_CLIP;
    maxBytes = (wholeNumber(opts.maxBytes, 'max-bytes') ?? 0) || (sinceWin !== null && sinceWin > 6 * 3_600_000 ? 32 : 8) * 1024 * 1024;
    const seats = opts.seat ? new Set(opts.seat.split(',').map(s => s.trim().toUpperCase()).filter(Boolean)) : null;
    q = { now: now.getTime(), since: sinceWin === null ? null : now.getTime() - sinceWin, turns, seats, grep: opts.grep?.trim() || null, clip, mail: opts.mail !== false };
  } catch (e) { err(`fed chatlog: ${(e as Error).message}`); return 2; }
  const collect = deps.collect ?? (async (input: { now: Date; sinceMs: number; maxBytes: number }) => (await import('./sources-live.js')).collectChatSources(input));
  // --turns alone: mails of the last day (the window is narrowed to the shown turns afterwards).
  const src = await collect({ now, sinceMs: q.since ?? now.getTime() - 24 * 3_600_000, maxBytes });
  const entries = buildChatlog(src.sessions, src.mails, q, src.facts);
  debug.log('fed.observe', 'chatlog', { entries: entries.length, sessions: src.sessions.length, mails: src.mails.length, unmeasured: src.unmeasured });
  if (opts.json) { out(JSON.stringify({ at: now.toISOString(), entries, unmeasured: src.unmeasured })); return 0; }
  out(`fed chatlog ${q.since === null ? `last ${q.turns} turn(s)/seat (mails: last 24h)` : `since ${new Date(q.since).toISOString()}`} · ${src.sessions.length} seat sessions · ${entries.filter(e => e.type === 'turn').length} turns · ${entries.filter(e => e.type === 'mail').length} mails${src.unmeasured.length ? ` · unmeasured: ${src.unmeasured.slice(0, 6).join(' · ')}` : ''}`);
  for (const line of formatChatlog(entries)) out(line);
  return 0;
}
