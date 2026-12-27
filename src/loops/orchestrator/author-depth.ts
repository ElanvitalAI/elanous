import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { effectiveInstanceRoot } from '../../instance/resolve.js';
import { debug } from '../../debug/log.js';
import { defaultListHarnessProcesses } from '../../harness/harness-cli-command.js';
import { listHarnessQueue, type QueueItem } from '../../harness/harness-queue.js';
import { releaseLedgerRoot } from '../../instance/resolve.js';
import { listChecklist, type ChecklistItem } from '../../release-loop/checklist.js';
import { listSchedules } from '../../release-loop/release-schedule.js';
import { getUserConfig, ORCHESTRATOR_DEFAULTS, type OrchestratorSeat } from '../../user-config.js';
import { checkAuthorInput } from './author-input-check.js';
import { AuthorLedger } from './author-ledger.js';
import { collectWork, findOverlaps, type WorkItem } from './overlap.js';
import { isTrafficLaunch, seatOfTree, trafficTick, TRAFFIC_SEATS } from './traffic.js';

export type AuthorCell = Pick<ChecklistItem, 'id' | 'title' | 'owner' | 'status' | 'evidence'> & { version: string };
export type AuthorQueueRow = Pick<QueueItem, 'seat' | 'status'> & Partial<Pick<QueueItem, 'input' | 'kind'>>;
/** One spot-supply result: a cell the seat is short of, typed so the author intake reads a proposal and not a log line. */
export type CellProposal = { kind: 'cell-proposal'; seat: OrchestratorSeat; cellId: string; version: string; title: string };
export type AuthorDepthResult = {
  proposals: CellProposal[];
  seats: Array<{ seat: OrchestratorSeat; cap: number | null; running: number | null; queued: number | null;
    target: number | null; short: number | null; wouldAuthor: Array<{ cellId: string; version: string; title: string }> }>;
  unreadable: Array<{ source: string; reason: string }>;
  receiptCounts?: { held: number; queuedForAuthor: number };
  receiptFailures?: number;
  approved?: Array<{ id: string; seat: OrchestratorSeat; cellId: string; version: string; title: string; text: string }>;
};
export type AuthorDepthInput = {
  seats: readonly OrchestratorSeat[];
  caps: Partial<Record<OrchestratorSeat, number | null>>;
  running: Partial<Record<OrchestratorSeat, number | null>> | null;
  queued: readonly AuthorQueueRow[] | null;
  cells: readonly AuthorCell[] | null;
  overlaps: readonly WorkItem[] | null;
  now: Date;
  unreadable?: AuthorDepthResult['unreadable'];
};

const cellRefs = (text: string): string[] => [...new Set([...text.matchAll(/\b\d+\.\d+\.\d+\s+칸\s+([A-Za-z][A-Za-z0-9-]*)/g)]
  .map(match => match[1]!))];

/** A shadow decision: candidates are compared against existing work, never entered into the queue. */
export function authorDepth({ seats, caps, running, queued, cells, overlaps, now, unreadable = [] }: AuthorDepthInput): AuthorDepthResult {
  const errors = [...unreadable];
  // Version selection happens in the collector at `now`; the pure calculation receives those cells already selected.
  // Reject an invalid snapshot clock rather than presenting its candidates as a valid shadow decision.
  const validClock = Number.isFinite(now.getTime());
  if (!validClock) errors.push({ source: 'clock', reason: 'invalid observation time' });
  const busy = queued === null ? null : queued.filter(row => row.status === 'queued' || row.status === 'launching');
  const queueWork: WorkItem[] = busy?.map((row, index) => ({
    kind: 'goal', ref: `queue:${index}`, seat: row.seat, files: [], cells: row.input ? cellRefs(row.input) : [],
  })) ?? [];
  const base = overlaps === null ? null : [...overlaps, ...queueWork];
  const unknownWorkCells = overlaps?.some(item => item.unreadable) ?? false;
  const availableCells = cells ?? [];
  // The collector supplies current release before next; numeric version order need not match release order.
  const versionOrder = new Map([...new Set(availableCells.map(cell => cell.version))]
    .map((version, index) => [version, index]));
  const missing = (source: string, seat: OrchestratorSeat): void => {
    if (!errors.some(item => item.source === source)) errors.push({ source, reason: `missing ${seat} observation` });
  };
  const rows = seats.map(seat => {
    const cap = caps[seat] ?? null;
    const active = running?.[seat] ?? null;
    if (cap === null) missing('caps', seat);
    if (active === null) missing('running', seat);
    if (queued === null) missing('queue', seat);
    if (cells === null && !errors.some(item => item.source === 'checklist' || item.source === 'versions')) missing('checklist', seat);
    if (overlaps === null || unknownWorkCells) missing('overlap', seat);
    const unknownQueueCells = busy?.some(row => row.seat === seat && (!row.input || cellRefs(row.input).length === 0)) ?? false;
    if (unknownQueueCells) missing('queue-cells', seat);
    const have = busy === null ? null : busy.filter(row => row.seat === seat).length;
    const depthKnown = cap !== null && active !== null && have !== null;
    const candidateKnown = validClock && cells !== null && base !== null && !unknownQueueCells && !unknownWorkCells;
    const target = cap === null || active === null ? null : Math.max(0, cap - active) + 2;
    const short = !depthKnown || !candidateKnown || target === null ? null : Math.max(0, target - have);
    return { seat, cap, running: active, queued: have, target, short,
      wouldAuthor: [] as Array<{ cellId: string; version: string; title: string }> };
  });
  const chosen = new Set<string>();
  for (const cell of [...availableCells].sort((a, b) => versionOrder.get(a.version)! - versionOrder.get(b.version)! || a.id.localeCompare(b.id))) {
    if (cell.status === 'green' || cell.status === 'done' || !cell.title.trim() || chosen.has(cell.id)) continue;
    const row = rows.find(entry => entry.seat === cell.owner?.split('/')[0]);
    if (!row || row.short === null || row.wouldAuthor.length >= row.short) continue;
    const candidate: WorkItem = { kind: 'goal', ref: `candidate:${cell.version}:${cell.id}`, seat: row.seat, files: [], cells: [cell.id] };
    if (findOverlaps([...base!, candidate]).some(overlap => overlap.type === 'cell' && overlap.cell === cell.id
      && overlap.refs.some(ref => ref.ref === candidate.ref))) continue;
    chosen.add(cell.id);
    row.wouldAuthor.push({ cellId: cell.id, version: cell.version, title: cell.title });
  }
  const proposals = rows.flatMap(row => row.wouldAuthor.map((cell): CellProposal => ({ kind: 'cell-proposal', seat: row.seat, ...cell })));
  return { proposals, seats: rows, unreadable: errors };
}

export interface CollectAuthorDepthDeps {
  root?: string;
  seats?: readonly OrchestratorSeat[];
  now?: Date;
  caps?: () => Partial<Record<OrchestratorSeat, number>>;
  running?: () => Partial<Record<OrchestratorSeat, number>>;
  queued?: () => readonly AuthorQueueRow[];
  cells?: (version: string) => readonly AuthorCell[];
  overlaps?: () => readonly WorkItem[];
  versions?: () => readonly [string, string];
  ledger?: Pick<AuthorLedger, 'request'>;
  log?: (category: string, event: string, data: Record<string, unknown>) => void;
  listProcesses?: typeof defaultListHarnessProcesses;
}

/** Budget for the shadow's process read (it runs inside the queue lock, whose waiters give up after 30 s). */
export const AUTHOR_DEPTH_PROCESS_DEADLINE_MS = 10_000;

function defaultVersions(now: Date, root = releaseLedgerRoot()): readonly [string, string] {
  if (!existsSync(join(root, 'release', 'features.sqlite'))) throw new Error('release schedule ledger unavailable');
  const upcoming = listSchedules(root).filter(row => row.cutAt && Date.parse(row.cutAt) > now.getTime())
    .sort((a, b) => Date.parse(a.cutAt) - Date.parse(b.cutAt));
  if (upcoming.length < 2) throw new Error('current and next release schedules unavailable');
  return [upcoming[0]!.version, upcoming[1]!.version];
}

/** Independent collection failures are surfaced, never substituted with an apparently empty source. */
export function collectAuthorDepth(deps: CollectAuthorDepthDeps = {}): AuthorDepthResult {
  const seats = deps.seats ?? TRAFFIC_SEATS;
  const now = deps.now ?? new Date();
  const unreadable: AuthorDepthResult['unreadable'] = [];
  const observe = <T>(source: string, read: () => T): T | null => {
    try { return read(); }
    catch (error) { unreadable.push({ source, reason: error instanceof Error ? error.message : String(error) }); return null; }
  };
  const cfg = deps.caps && deps.running ? null : observe('config', () => getUserConfig().loops?.orchestrator ?? ORCHESTRATOR_DEFAULTS);
  const caps = deps.caps ? observe('caps', deps.caps) : cfg === null ? null : observe('caps', () => cfg.seatCaps);
  const queued = observe('queue', deps.queued ?? (() => listHarnessQueue({ root: deps.root })));
  const releaseRoot = deps.root ?? releaseLedgerRoot();
  const versions = observe('versions', deps.versions ?? (() => defaultVersions(now, releaseRoot)));
  const cells = versions === null ? null : observe('checklist', () => versions.flatMap(version => {
    if (!deps.cells && !existsSync(join(releaseRoot, 'release', 'features.sqlite')))
      throw new Error('checklist ledger unavailable');
    return deps.cells?.(version) ?? listChecklist(version, deps.root).items.map(item => ({ ...item, version }));
  }));
  // Without release cells there is no candidate to compare, and the host reads below are the expensive ones (every launch's
  // cwd · open PRs over the network) — a fresh --test universe has no release ledger, so it skips them (10-08 tick hang).
  const noCells = cells === null && !deps.cells;
  if (noCells && !deps.running && cfg !== null) unreadable.push({ source: 'running', reason: 'skipped: no release cells to compare' });
  const running = deps.running ? observe('running', deps.running) : cfg === null || noCells ? null : observe('running', () => {
    // Only launch processes are counted, so only they need a cwd; the whole read is bounded because the queue tick runs
    // this shadow inside its lock (10-08: ~490 host processes × lsof kept a --test tick for minutes).
    const started = Date.now();
    const observation = (deps.listProcesses ?? defaultListHarnessProcesses)({ include: record => isTrafficLaunch(record.command),
      cwdOnly: true, deadlineMs: AUTHOR_DEPTH_PROCESS_DEADLINE_MS });
    if (observation.status !== 'ok') throw new Error(`process observation ${observation.status}`);
    const late = observation.records.filter(process => process.cwdFailureReason?.startsWith('observation deadline')).length;
    (deps.log ?? ((category: string, event: string, data: Record<string, unknown>) => debug.log(category, event, data)))(
      'loop.orchestrator', 'author-depth-processes', { launches: observation.records.length, late, ms: Date.now() - started,
        deadlineMs: AUTHOR_DEPTH_PROCESS_DEADLINE_MS });
    if (late) throw new Error(`process observation deadline ${AUTHOR_DEPTH_PROCESS_DEADLINE_MS}ms: ${late} launch cwd(s) unread`);
    const processes = observation.records.map(process => ({ ...process,
      seat: seatOfTree(process.cwdStatus === 'unknown' ? undefined : process.cwd, cfg) }));
    const measured = trafficTick({ processes, now, caps: cfg.seatCaps, openCells: [] });
    if (measured.unassigned) throw new Error(`${measured.unassigned} unassigned harness launch process(es)`);
    return Object.fromEntries(measured.seats.map(row => [row.seat, row.running]));
  });
  if (noCells && !deps.overlaps) unreadable.push({ source: 'overlap', reason: 'skipped: no release cells to compare' });
  const overlaps = noCells && !deps.overlaps ? null : observe('overlap', deps.overlaps ?? (() => {
    const observed = collectWork();
    if (observed.unreadableTrees || observed.unreadableGoals || observed.work.some(item => item.unreadable))
      throw new Error(`incomplete work observation: trees=${observed.unreadableTrees} goals=${observed.unreadableGoals}`);
    return observed.work;
  }));
  const result = authorDepth({ seats, now, caps: caps ?? {}, running, queued, cells, overlaps, unreadable });
  const log = deps.log ?? ((category: string, event: string, data: Record<string, unknown>) => debug.log(category, event, data));
  for (const row of result.seats) log('loop.orchestrator', 'would-author', {
    seat: row.seat, target: row.target, have: row.queued, short: row.short, cells: row.wouldAuthor,
  });
  for (const proposal of result.proposals) log('loop.orchestrator', 'cell-proposal', { ...proposal });
  const ledger = deps.ledger ?? new AuthorLedger(deps.root === undefined ? {} : { path: join(deps.root, 'orchestrator', 'author-ledger.sqlite') });
  const receiptCounts = { held: 0, queuedForAuthor: 0 };
  const approved: NonNullable<AuthorDepthResult['approved']> = [];
  let receiptFailures = 0;
  for (const candidate of result.proposals) {
    const cell = cells?.find(item => item.id === candidate.cellId && item.version === candidate.version);
    try {
      if (!cell) throw new Error('selected cell unavailable');
      const text = cell.evidence ?? '';
      const check = checkAuthorInput({ title: cell.title, text, cellId: cell.id, version: cell.version });
      const receipt = ledger.request({ seat: candidate.seat, cellId: cell.id, version: cell.version, title: cell.title,
        text, check: { verdict: check.verdict, signals: check.signals, ratio: check.implementationRatio } });
      if (receipt.status === 'held') receiptCounts.held++;
      if (receipt.status === 'queued-for-author') {
        receiptCounts.queuedForAuthor++;
        approved.push({ id: receipt.id, seat: candidate.seat, cellId: cell.id, version: cell.version, title: cell.title, text });
      }
    } catch (error) {
      receiptFailures++;
      result.unreadable.push({ source: 'author-ledger', reason: `${candidate.version} ${candidate.cellId}: ${error instanceof Error ? error.message : String(error)}` });
    }
  }
  result.receiptCounts = receiptCounts;
  result.receiptFailures = receiptFailures;
  result.approved = approved;
  return result;
}

const SHADOW_INTERVAL_MS = 30 * 60_000;

/** The queue tick serializes callers; stamp before collection so even a failing shadow cannot run every two minutes. */
export function runAuthorDepthShadow(root = effectiveInstanceRoot(), now = new Date(), collect = collectAuthorDepth): AuthorDepthResult | undefined {
  const path = join(root, 'orchestrator', 'author-depth-shadow-at');
  const time = now.getTime();
  if (!Number.isFinite(time)) throw new Error('invalid author-depth shadow clock');
  if (existsSync(path)) {
    const last = Date.parse(readFileSync(path, 'utf8').trim());
    if (!Number.isFinite(last)) throw new Error('invalid author-depth shadow marker');
    if (time - last < SHADOW_INTERVAL_MS) return;
  }
  mkdirSync(join(root, 'orchestrator'), { recursive: true });
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, now.toISOString(), { flag: 'wx', mode: 0o600 });
    renameSync(temporary, path);
  } catch (error) {
    try { unlinkSync(temporary); } catch { /* No temporary file to remove. */ }
    throw error;
  }
  const result = collect({ root, now });
  if (result.unreadable.length || result.receiptFailures || !result.receiptCounts) {
    throw new Error(`author-depth shadow incomplete: ${JSON.stringify({ unreadable: result.unreadable, receiptFailures: result.receiptFailures })}`);
  }
  return result;
}

export function authorDepthLines(result: AuthorDepthResult): string[] {
  return result.seats.map(row => `${row.seat} ${row.running ?? '?'}/${row.cap ?? '?'} · 대기 ${row.queued ?? '?'} · 목표 ${row.target ?? '?'} · 모자람 ${row.short ?? '?'} → ${row.wouldAuthor.map(cell => cell.cellId).join(', ') || '없음'}`);
}

if (import.meta.main) {
  try {
    if (process.argv.slice(2).some(arg => arg !== '--json')) throw new Error('usage: author-depth.ts [--json]');
    const result = collectAuthorDepth();
    if (process.argv.includes('--json')) console.log(JSON.stringify(result));
    else {
      for (const line of authorDepthLines(result)) console.log(line);
      for (const source of result.unreadable) console.error(`author-depth ${source.source}: ${source.reason}`);
    }
  } catch (error) {
    console.error(`author-depth: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
