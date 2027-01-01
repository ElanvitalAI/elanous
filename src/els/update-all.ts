/** Gracefully move ELS seat tabs on this host and explicitly pinned remote hosts. */
import { existsSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { authorizeSeatControl } from '../seat/seat-control.js';
import type { SeatControlExpected } from '../cli/seat-control-cli.js';
import { seatOfFolder } from '../seat/seat-identity.js';
import { HERDR_HOST_NAME } from './herdr-host.js';
import { detectRuntime, executableOf } from './runtime-adapters/index.js';
import { REGISTRY_HEALTH } from '../kit/resource-facts/host-tags.js';
import { retiredSeats } from '../nexus/world/guide/adapters/federation.js';
import { crownSeat, isOpFaceSeat, OP_ORGAN } from '../seat/director-seat.js';

// Use the same retirement evidence for target selection, local-only SSH children and reporting.
export function updateAllRetiredSeats(stateRoot: string): ReadonlySet<string> {
  let text: string | null = null;
  try { text = readFileSync(join(stateRoot, 'federation.yaml'), 'utf8'); } catch { /* no explicit retirements */ }
  const seats = retiredSeats(text);
  // After the registry cutover the former console address names only the organ.
  if (crownSeat() !== OP_ORGAN) seats.add(OP_ORGAN);
  return seats;
}

export interface UpdateAllPolicy {
  readonly unreachableHostHealth: readonly string[];
  readonly nonElnRuntimes: readonly string[];
  readonly remoteRetry: {
    readonly maxAttempts: number;
    readonly backoffMs: readonly number[];
  };
  readonly buildLag: {
    readonly incidentThresholdMin: number;
  };
  /** Scheduling budget for one host tick; unfinished seat steps resume on the next tick. */
  readonly remoteUpdateTimeoutMs: number;
  readonly remoteSeatTimeoutMs: number;
  /** UPDATE-ALL-REMOTE-NO-TURN-WAIT: a remote `--local-only` child's verify window for idle in-place restarts (policy
   *  remote_local_verify_ms) — busy tabs are never waited for there. Must stay below remoteSeatTimeoutMs. */
  readonly remoteLocalVerifyMs: number;
  /** WATCHED-TAB-WAITS: how long the person of an open tab must be quiet before the tab moves. */
  readonly watchedTabQuietMs: number;
}

const DEFAULT_UPDATE_ALL_POLICY_PATH = join(import.meta.dir, '../../graphs/policies/update-all.yaml');

const isPositiveInt = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value === Math.abs(value) && value !== 0;

let cachedUpdateAllPolicy: { readonly path: string; readonly value: UpdateAllPolicy } | undefined;

export function loadUpdateAllPolicy(policyPath: string = DEFAULT_UPDATE_ALL_POLICY_PATH): UpdateAllPolicy {
  if (cachedUpdateAllPolicy && cachedUpdateAllPolicy.path === policyPath) return cachedUpdateAllPolicy.value;
  const fallback: UpdateAllPolicy = {
    unreachableHostHealth: [],
    nonElnRuntimes: ['codex', 'claude', 'grok', 'agy', 'shell'],
    remoteRetry: { maxAttempts: 3, backoffMs: [1000, 2000, 4000] },
    buildLag: { incidentThresholdMin: 60 },
    remoteUpdateTimeoutMs: 8 * 60 * 1000, // not-policy: fallback mirror of update-all.yaml remote_update_timeout_ms
    remoteSeatTimeoutMs: 150_000, // not-policy: fallback mirror of remote_seat_timeout_ms
    watchedTabQuietMs: 10 * 60 * 1000, // not-policy: fallback mirror of update-all.yaml watched_tab_quiet_ms
    remoteLocalVerifyMs: 2 * 60 * 1000, // not-policy: fallback mirror of update-all.yaml remote_local_verify_ms
  };
  try {
    if (!existsSync(policyPath)) return fallback;
    const raw = parseYaml(readFileSync(policyPath, 'utf8')) as {
      unreachable_host_health?: unknown;
      non_eln_runtimes?: unknown;
      remote_retry?: { max_attempts?: unknown; backoff_ms?: unknown };
      build_lag?: { incident_threshold_min?: unknown };
      remote_update_timeout_ms?: unknown;
      remote_local_verify_ms?: unknown;
      watched_tab_quiet_ms?: unknown;
      remote_seat_timeout_ms?: unknown;
    } | null;
    if (!raw || typeof raw !== 'object') return fallback;
    const nonElnRuntimes = Array.isArray(raw.non_eln_runtimes)
      ? raw.non_eln_runtimes.filter((item): item is string => typeof item === 'string' && item.trim().length !== 0).map(item => item.trim().toLowerCase())
      : fallback.nonElnRuntimes;
    const maxAttempts = isPositiveInt(raw.remote_retry?.max_attempts) ? raw.remote_retry.max_attempts : fallback.remoteRetry.maxAttempts;
    const backoffMs = Array.isArray(raw.remote_retry?.backoff_ms)
      ? raw.remote_retry.backoff_ms.filter(isPositiveInt)
      : fallback.remoteRetry.backoffMs;
    const incidentThresholdMin = isPositiveInt(raw.build_lag?.incident_threshold_min)
      ? raw.build_lag.incident_threshold_min
      : fallback.buildLag.incidentThresholdMin;
    const value: UpdateAllPolicy = {
      unreachableHostHealth: REGISTRY_HEALTH.filter(state => state !== 'ready'
        && Array.isArray(raw.unreachable_host_health) && raw.unreachable_host_health.includes(state)),
      nonElnRuntimes: nonElnRuntimes.length !== 0 ? nonElnRuntimes : fallback.nonElnRuntimes,
      remoteRetry: { maxAttempts, backoffMs: backoffMs.length !== 0 ? backoffMs : fallback.remoteRetry.backoffMs },
      buildLag: { incidentThresholdMin },
      remoteUpdateTimeoutMs: isPositiveInt(raw.remote_update_timeout_ms)
        ? Math.min(raw.remote_update_timeout_ms, fallback.remoteUpdateTimeoutMs)
        : fallback.remoteUpdateTimeoutMs,
      remoteSeatTimeoutMs: isPositiveInt(raw.remote_seat_timeout_ms) ? Math.min(raw.remote_seat_timeout_ms, fallback.remoteSeatTimeoutMs) : fallback.remoteSeatTimeoutMs,
      watchedTabQuietMs: isPositiveInt(raw.watched_tab_quiet_ms) ? raw.watched_tab_quiet_ms : fallback.watchedTabQuietMs,
      remoteLocalVerifyMs: isPositiveInt(raw.remote_local_verify_ms) ? raw.remote_local_verify_ms : fallback.remoteLocalVerifyMs,
    };
    cachedUpdateAllPolicy = { path: policyPath, value };
    return value;
  } catch {
    return fallback;
  }
}

export interface UpdatePane {
  readonly address: string;
  readonly host: string;
  readonly reach: string;
  readonly seat?: string | null;
  readonly state: string;
  readonly cwd: string;
  readonly pid?: number;
  readonly kind?: string;
  readonly build?: { readonly sha?: string | null; readonly desired?: string | null; readonly age?: string };
  readonly command?: readonly string[] | null;
  readonly fgCommand?: readonly string[] | null;
  readonly pane?: string;
  readonly tab?: string;
  readonly workspace?: string;
  readonly title?: string;
  /** When a person was last active in a view open on this pane now (wall ms) — absent = nobody has it open. */
  readonly personAt?: number;
}

export interface BuildCounts {
  desired: string | null;
  hosts: Record<string, { new: number; old: number; unknown: number }>;
}

/** Count only ELS tabs; missing or incomparable identities are never presented as old. */
export function countTabBuilds(panes: readonly UpdatePane[], desired: string | null | undefined, hostNames: readonly string[] = []): BuildCounts {
  const counts = new Map<string, { new: number; old: number; unknown: number }>();
  for (const host of hostNames) counts.set(host, { new: 0, old: 0, unknown: 0 });
  const target = desired?.toLowerCase() ?? null;
  for (const pane of panes) {
    if (pane.kind !== 'eln' || pane.state === 'exited') continue;
    const host = counts.get(pane.host) ?? { new: 0, old: 0, unknown: 0 };
    counts.set(pane.host, host);
    const sha = pane.build?.sha?.toLowerCase();
    if (!target || !sha || !/^[a-f0-9]{7,40}$/.test(target) || !/^[a-f0-9]{7,40}$/.test(sha)) host.unknown++;
    else if (target.startsWith(sha) || sha.startsWith(target)) host.new++;
    else host.old++;
  }
  return { desired: target, hosts: Object.fromEntries(counts) };
}

export function buildCountsLine(counts: BuildCounts): string {
  const hosts = Object.entries(counts.hosts).map(([host, n]) => `${host}: new ${n.new} old ${n.old}${n.unknown ? ` unknown ${n.unknown}` : ''}`);
  return `build ${counts.desired?.slice(0, 12) ?? 'unknown'} · ${hosts.length ? hosts.join(' · ') : 'no hosts'}`;
}

export interface UpdateSeatRow {
  readonly id: string;
  readonly seat?: string;
  readonly ownerPid: number;
  readonly alive: boolean;
  readonly kind: string;
  readonly sessionId: string;
  readonly workdir?: string;
  /** Registration time. An in-place execve restart keeps the pid but re-registers with a newer startedAt. */
  readonly startedAt?: number;
  readonly build?: { readonly sha: string; readonly source: string };
  /** Optional busy indicator for idle in-place replacement vs busy turn-boundary deferral. */
  readonly busy?: boolean;
  readonly turnState?: 'busy' | 'idle';
  /** Optional preserved runtime state digest verified across in-place replacement. */
  readonly stateHash?: string;
}

export interface UpdateResultRow {
  readonly tab: string;
  readonly seat: string;
  readonly result: 'updated' | 'waiting' | 'failed' | 'skipped' | 'skipped-unreachable';
  readonly detail: string;
  readonly runtime?: string;
  /** Verified executed installed SHA for this row. */
  readonly executedSha?: string;
  /** Verified preserved session ID for this row. */
  readonly verifiedSessionId?: string;
  /** Explicit failure/wait/skip cause. */
  readonly cause?: string;
  /** Verified replacement path for eln tabs. */
  readonly replaceMode?: 'in-place-idle' | 'turn-boundary' | 'already-current';
}

export interface FollowUpCatchUpRequest {
  readonly fromSha: string;
  readonly toDesired?: string;
  readonly toInstalled?: string;
  readonly reason: 'target-changed-during-migration';
}

export interface FollowUpCatchUpRecord {
  readonly fromSha: string;
  readonly toDesired?: string;
  readonly toInstalled?: string;
  readonly requested: boolean;
  readonly coalescedCount: number;
  readonly detail?: string;
}

export interface RemoteRetryTrace {
  readonly host: string;
  readonly attempts: number;
  readonly states: readonly ('waiting' | 'updated' | 'failed')[];
  readonly finalState: 'updated' | 'waiting' | 'failed';
  readonly cause?: string;
}

export interface UpdateAllDeps {
  readonly sender: () => string | null;
  readonly expectedDesired?: string;
  /** The CLI's guarded installation and human approval, before any target or pane work. */
  readonly prepare?: () => Promise<void>;
  readonly target: () => { desired: string | undefined; installed: string | undefined };
  readonly list: () => Promise<{ panes: readonly UpdatePane[]; hosts: readonly { name: string; reach: string }[];
    hostsProblem?: string; rejectedHosts?: readonly string[]; noElsUrlHosts?: readonly string[] }>;
  readonly seats: () => readonly UpdateSeatRow[];
  readonly retiredSeats?: () => ReadonlySet<string>;
  /** Federation-declared runtime for a seat (e.g. agy · claude · codex · eln · unknown). */
  readonly seatRuntime?: (seat: string) => string | undefined;
  /** pid → ppid snapshot of this host's process table. After a turn-boundary migration the live TUI
   * is a descendant of the pane pid, so exact ownerPid === pane.pid misses it (OP #134152). */
  readonly processTree?: () => ReadonlyMap<number, number> | undefined;
  /** Must call the existing seat-control migrate door, not write to a pane. */
  readonly migrate: (seat: string, expected: SeatControlExpected) => Promise<{ status: string; reason?: string }>;
  /** RAIL-UPDATE-RC-SEMANTICS: restart an outdated `loop view <agent>` tab onto the newly installed build. */
  readonly restartLoopView?: (input: { readonly pane: UpdatePane; readonly agent: string; readonly desired: string }) => Promise<{ ok: boolean; detail?: string }>;
  /** SEAT-IDENTITY-WITHOUT-SEAT-STATE: register the seat on a live TUI row that booted without one (compare-and-set ·
   *  true = written). Absent = such a row is reported, never migrated. */
  readonly stampSeat?: (rowId: string, seat: string) => boolean;
  /** One pinned remote host runs its own local update path and returns rows for its exact listed panes. */
  readonly remoteUpdate?: (host: { readonly name: string; readonly reach: string }, panes: readonly UpdatePane[], desired: string) => Promise<{
    readonly result: UpdateResultRow['result']; readonly detail: string; readonly panes: readonly UpdateResultRow[]; readonly requested?: number;
  }>;
  /** Readiness probe for a remote host restarting ELS before bounded retry. */
  readonly remoteReady?: (host: { readonly name: string; readonly reach: string }) => Promise<boolean>;
  /** Bounded backoff retry config for transient remote readiness failures. */
  readonly remoteRetry?: { readonly maxAttempts?: number; readonly backoffMs?: readonly number[] };
  /** Coalesced follow-up catch-up hook invoked at most once when a newer SHA B appears while pinned to A. */
  readonly requestFollowUpCatchUp?: (req: FollowUpCatchUpRequest) => Promise<{ ok: boolean; detail?: string }> | { ok: boolean; detail?: string };
  readonly progress?: (message: string) => void;
  /** Injectable interval for deterministic remote-wait simulations. */
  readonly every?: (callback: () => void, ms: number) => () => void;
  readonly sleep: (ms: number) => Promise<void>;
  readonly now: () => number;
  /** ELS-BATON-AUTO-ON-RESTART: OP never goes down with its acting seat. With this port, OP migrates
   * only after the acting seat is migrated and alive, and only after the OP lease was handed to it. */
  readonly baton?: UpdateBatonPort;
  readonly timeoutMs?: number;
  /** Remote child only: the SSH parent owns federation; this invocation may see this host alone. */
  readonly localOnly?: boolean;
  readonly onlyTabs?: readonly string[];
  /** UPDATE-ALL-GRAPH: the graph's `remote` node already caught up the remote hosts (in parallel) — use its rows, never re-run them. */
  readonly remoteRows?: { readonly rows: readonly UpdateResultRow[]; readonly requested?: number };
  /** UPDATE-ALL-GRAPH: seats whose migration an earlier tick already requested (wave ledger) — matched by the same TUI row,
   *  they are waited on again instead of sent a second migrate. */
  readonly deferBusy?: boolean;
  readonly carried?: Readonly<Record<string, CarriedWait>>;
  /** UPDATE-ALL-GRAPH: every change of the waiting set, so a run killed mid-wait (rail rc 124) leaves them in the wave ledger. */
  readonly onWaits?: (waits: Record<string, CarriedWait>) => void;
  /** UPDATE-ALL-GRAPH: at the slice deadline a deferred OP is carried to the next tick (a waiting row) — no baton skip alert. */
  readonly carryDeferredOp?: boolean;
}

/** A seat whose turn-boundary migration was requested and not yet verified — the wave ledger's carried state. */
export interface CarriedWait {
  readonly unrequested?: boolean;
  readonly tab: string;
  readonly rowId: string;
  readonly ownerPid: number;
  readonly startedAt?: number;
  readonly oldBuild: string;
  readonly sessionId: string;
  readonly cwd: string;
}

export interface UpdateBatonPort {
  /** The seat that holds OP authority while OP restarts (cell: TC). */
  readonly acting: string;
  /** ELS-BATON-ACTING-FALLBACK: healthy seats that may hold the lease when `acting` is still restarting after the
   * patience window, or is down. Tried in order. */
  readonly fallbacks?: readonly string[];
  /** Hand OP → `acting` (the chosen seat) right before OP is stopped; `exclude` = the old OP TUI pids (they must not count as the new OP). */
  hand(reason: string, exclude: readonly number[], acting: string): Promise<{ ok: boolean; reason?: string }>;
  /** The new OP is verified: give the lease back (idempotent — the server may already have returned it). */
  giveBack(memo: string): Promise<boolean>;
  /** OP is skipped this wave: one log line and one alert. */
  skip(reason: string): Promise<void>;
}

const SHA = /^[a-f0-9]{40}$/i;
const SEAT = /^[A-Z][A-Z0-9_-]{0,63}$/;
const DEFAULT_TIMEOUT_MS = 30 * 60 * 1000;
/** How long OP waits for the designated acting seat (TC) to finish its own restart before a healthy fallback takes the lease. */
const BATON_PATIENCE_MS = 10 * 60 * 1000;
/** Past the run deadline, OP alone keeps waiting this much longer (11-26: every rail skipped OP because TC's turn
 * boundary came after the deadline and the CEO migrated OP by hand). */
const BATON_EXTRA_MS = 20 * 60 * 1000;

/** One plain line for a refusal reason; the operator-seat refusal says where to run from. */
export function updateAllReasonText(reason: string, sender: string | null, cwd: string): string {
  if (reason !== 'operator-seat-required') return reason;
  return `operator-seat-required — update-all runs as OP (or RES-INFRA), but this shell is ${sender ? `seat ${safe(sender)}` : 'not a seat'} (cwd ${safe(cwd)}). `
    + 'Run it from ~/elanous-hq/seats/OP (cd ~/elanous-hq/seats/OP && els update-all), or set COORD_ID=OP.';
}

function safe(value: string): string { return value.replace(/[\x00-\x1f\x7f-\x9f|]/g, ' ').slice(0, 160); }

export function updateResultsTable(rows: readonly UpdateResultRow[]): string {
  return ['| Tab | Seat | Runtime | Result | Detail |', '|---|---|---|---|---|',
    ...rows.map(row => `| ${safe(row.tab)} | ${safe(row.seat)} | ${safe(row.runtime ?? 'unknown')} | ${row.result} | ${safe(row.detail)} |`)].join('\n');
}

/** The read-only trigger list can inherit a seat label without running that seat's TUI. */
export function isTriggersMonitor(pane: UpdatePane): boolean {
  const command = pane.fgCommand ?? pane.command ?? [];
  const loop = command.indexOf('loop');
  const space = command[loop + 3];
  return loop > 0 && command[loop + 1] === 'trigger' && command[loop + 2] === 'triggers'
    && !!space && !space.startsWith('-') && detectRuntime({ cmdline: command }) === 'eln'
    && basename(command[loop - 1]!) === executableOf(command);
}

function isNonElnPreviewPane(pane: UpdatePane, nonEln: readonly string[]): boolean {
  if (isTriggersMonitor(pane)) return true;
  const kind = (pane.kind ?? '').trim().toLowerCase();
  if (kind && (nonEln.includes(kind) || (kind !== 'eln' && kind !== 'pty'))) return true;
  // Seatless plain utility shells (e.g. watch · board · loops) without eln kind are not eln TUI build targets.
  if (pane.seat === null && kind !== 'eln') return true;
  return false;
}

/** Preview uses self-reported build metadata; missing information is never counted as zero. */
export function updatePreview(listing: { panes: readonly UpdatePane[]; hosts: readonly { name: string; reach: string }[] }, version: string, installed: string, desired: string): string {
  const nonEln = loadUpdateAllPolicy().nonElnRuntimes;
  const counts = listing.hosts.map(host => {
    const panes = listing.panes.filter(p => p.host === host.name && p.state !== 'exited' && !isNonElnPreviewPane(p, nonEln));
    const age = (p: UpdatePane) => p.build?.desired?.toLowerCase() === desired.toLowerCase() ? p.build.age : 'unknown';
    const names = new Set(panes.filter(p => p.seat && age(p) === 'older').map(p => p.seat!));
    const unknown = host.reach === 'down' || panes.some(p => p.seat === undefined || (p.seat && age(p) !== 'older' && age(p) !== 'current'));
    return { label: host.reach === 'local' ? 'this Mac' : safe(host.name), count: names.size, unknown };
  });
  const n = counts.reduce((sum, host) => sum + host.count, 0);
  const unknown = counts.some(host => host.unknown);
  const installedText = installed.toLowerCase() === desired.toLowerCase()
    ? `This Mac already has ${safe(version)} (${safe(installed.slice(0, 8))}).`
    : `This Mac has ${safe(version)} (${safe(installed.slice(0, 8))}); it will be updated.`;
  return `${installedText} ${unknown ? 'At least ' : ''}${n} seats are still on an older build (${counts.map(host => `${host.label} ${host.count}${host.unknown ? '+' : ''}`).join(' · ')}).${unknown ? ' Some seat or build information is unavailable.' : ''} Each switches to the new build when its current turn ends. Continue? [y/N] `;
}

export function updateInstallProgress(status: string, requested: number | undefined): string {
  return `Install: ${status} · Migration requested for ${requested ?? 'an unknown number of'} seats · Progress every 30s`;
}

/** Screens that rest while nobody looks: the server tells them when somebody comes (loop-view-visibility.ts). */
export function restsUnseen(command: readonly string[] | null | undefined): boolean {
  return loopViewAgentOf(command) !== undefined || !!command?.some((word, k) => word === 'loop' && command[k + 1] === 'trigger' && /^(?:loops|triggers)$/u.test(command[k + 2] ?? ''));
}

/** Pure mirror of loopViewPaneAgent (src/federation/up-plan.ts — no src/loop-agent import): extracts `<agent>` from `… loop view <agent>`. */
export function loopViewAgentOf(command: readonly string[] | null | undefined): string | undefined {
  if (!command) return undefined;
  for (let k = 0; k + 2 < command.length; k++) {
    if (command[k] === 'loop' && command[k + 1] === 'view' && command[k + 2] && !command[k + 2]!.startsWith('-')) {
      return command[k + 2];
    }
  }
  return undefined;
}

function skipReasonLabel(row: UpdateResultRow): string {
  if (row.result === 'skipped-unreachable') return row.result;
  if (row.detail.startsWith('unidentified tab')) return 'unidentified';
  if (row.detail === 'exited') return 'exited';
  if (row.runtime === 'loop' || row.cause === 'loop-view') return 'loop-view';
  if (row.detail.includes('non-eln') || row.detail.includes('not an eln TUI') || row.detail.includes('uses new install on next command')) return 'non-eln';
  if (row.detail === 'not a seat tab') return 'non-seat';
  return safe(row.cause ?? row.detail).slice(0, 24) || 'other';
}

/** RAIL-UPDATE-RC-SEMANTICS: compact one-line rail receipt summary «updated N · carried M · skipped K(이유)». */
export function railUpdateSummaryLine(rows: readonly UpdateResultRow[], carried = 0): string {
  const tabs = rows.filter(row => !row.tab.endsWith(':*'));
  const updated = tabs.filter(row => row.result === 'updated').length;
  const waitingRows = tabs.filter(row => row.result === 'waiting').length;
  const carriedCount = Math.max(carried, waitingRows);
  const skippedRows = tabs.filter(row => row.result === 'skipped' || row.result === 'skipped-unreachable');
  const failed = rows.filter(row => row.result === 'failed').length;
  const skipByReason = new Map<string, number>();
  for (const row of skippedRows) {
    const label = skipReasonLabel(row);
    skipByReason.set(label, (skipByReason.get(label) ?? 0) + 1);
  }
  const reasonsTxt = [...skipByReason.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([label, count]) => `${label} ${count}`)
    .join(', ');
  return `updated ${updated} · carried ${carriedCount} · skipped ${skippedRows.length}${reasonsTxt ? `(${reasonsTxt})` : ''}${failed ? ` · failed ${failed}` : ''}`;
}

export function updateSummary(rows: readonly UpdateResultRow[]): string {
  const nonEln = loadUpdateAllPolicy().nonElnRuntimes;
  const seats = new Map<string, UpdateResultRow>();
  for (const row of rows) if (row.seat && !row.tab.endsWith(':*') && !nonEln.includes(row.runtime ?? '')) {
    const key = `${row.tab.split(':')[0]}:${row.seat}`;
    const prior = seats.get(key);
    const rank = { 'skipped-unreachable': 0, skipped: 0, updated: 1, waiting: 2, failed: 3 } as const;
    if (!prior || rank[row.result] > rank[prior.result]) seats.set(key, row);
  }
  const values = [...seats.entries()];
  const migrated = values.filter(([, row]) => row.result === 'updated').length;
  const waiting = values.filter(([, row]) => row.result === 'waiting');
  const failed = values.filter(([, row]) => row.result === 'failed');
  const failedHosts = rows.filter(row => row.tab.endsWith(':*') && row.result === 'failed').map(row => safe(row.tab));
  const others = rows.filter(row => nonEln.includes(row.runtime ?? '') && !row.tab.endsWith(':*')).length;
  const eln = rows.filter(row => !row.tab.endsWith(':*') && row.seat && !nonEln.includes(row.runtime ?? ''));
  const tabCount = (result: UpdateResultRow['result']) => eln.filter(row => row.result === result).length;
  const unidentified = rows.filter(row => !row.tab.endsWith(':*') && !row.seat && row.detail.startsWith('unidentified tab')).map(row => safe(row.tab));
  const skipped = rows.filter(row => row.result === 'skipped-unreachable');
  const skippedLine = skipped.length ? `\nskipped-unreachable ${skipped.length} (${skipped.map(row => safe(row.tab)).join(', ')})` : '';
  return `Done: migrated ${migrated} · waiting ${waiting.length}${waiting.length ? ` (${waiting.map(([name, row]) => `${safe(name)}: ${safe(row.detail)}`).join(', ')})` : ''} · unreachable ${failed.length}${failed.length ? ` (${failed.map(([name]) => safe(name)).join(', ')})` : ''}${failedHosts.length ? ` · unreachable hosts ${failedHosts.length} (${failedHosts.join(', ')})` : ''}\neln tabs: migrated ${tabCount('updated')} / waiting ${tabCount('waiting')} / unreachable ${tabCount('failed')} · other runtimes: ${others} (no migration needed)${skippedLine}${unidentified.length ? `\nunidentified eln tabs: ${unidentified.length} (${unidentified.join(', ')}) — no seat identity, not migrated` : ''}`;
}

/** REMOTE-UPDATE-TRANSPORT ④ (11-30): a remote host whose update failed is an incident owned by the update-all repair owner (kit/incident ·
 *  one key per host · idempotent) — not only an rc 1 line in a rail log. A host that updated this run resolves its key. */
export const remoteUpdateIncidentKey = (host: string): string => `els-update-all-remote:${host}`;
export function remoteUpdateIncidents(rows: readonly UpdateResultRow[]): { raise: { host: string; detail: string }[]; resolve: string[] } {
  const raise: { host: string; detail: string }[] = []; const resolve: string[] = [];
  for (const row of rows) {
    if (!row.tab.endsWith(':*')) continue;
    const host = row.tab.slice(0, -2);
    if (!host || host === HERDR_HOST_NAME) continue;
    if (row.result === 'failed' || row.result === 'skipped-unreachable') {
      const panes = rows.filter(r => r.tab.startsWith(`${host}:`) && !r.tab.endsWith(':*')
        && (r.result === 'failed' || r.result === 'skipped-unreachable')).length;
      raise.push({ host, detail: `els update-all: remote host ${host} not updated — ${row.detail} · ${panes} tab(s) left on their old build` });
    } else if (row.result === 'updated') resolve.push(host);
  }
  return { raise, resolve };
}

/** UNIDENTIFIED-TABS-OWNER: a seatless stale eln tab cannot be migrated automatically; it becomes one
 *  `unidentified-tab-stale:<tab>` incident owned by the update-all repair owner (UPDATE-ALL-GRAPH · 대표 12-01 «REL 이 하게»:
 *  read from graphs/policies/liaison-map.yaml events — never a constant here) with target, reason, and a restart-or-cleanup
 *  action (update-all itself never deletes or restarts unidentified tabs). */
export const UNIDENTIFIED_TAB_INCIDENT_KIND = 'unidentified-tab-stale';
export const unidentifiedTabIncidentKey = (tab: string): string => `${UNIDENTIFIED_TAB_INCIDENT_KIND}:${tab}`;

export interface UnidentifiedTabAction {
  readonly kind: 'restart-or-cleanup';
  readonly owner: string;
  readonly target: string;
  readonly restartCommand: string;
  readonly cleanupCommand: string;
}

export interface UnidentifiedTabIncidentPlan {
  readonly kind: typeof UNIDENTIFIED_TAB_INCIDENT_KIND;
  readonly key: string;
  readonly tab: string;
  readonly reason: string;
  readonly owner: string;
  readonly action: UnidentifiedTabAction;
  readonly detail: string;
}

export function unidentifiedTabIncidents(rows: readonly UpdateResultRow[], owner: string): {
  raise: UnidentifiedTabIncidentPlan[];
  resolve: string[];
} {
  const raise: UnidentifiedTabIncidentPlan[] = [];
  const resolve: string[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    if (!row.tab || row.tab.endsWith(':*')) continue;
    const isNonEln = !!row.runtime && !['eln', 'unknown'].includes(row.runtime);
    if (isNonEln) continue;
    if (!row.seat && row.result === 'skipped' && row.detail.startsWith('unidentified tab')) {
      if (seen.has(row.tab)) continue;
      seen.add(row.tab);
      const target = safe(row.tab);
      const reason = safe(row.detail);
      const action: UnidentifiedTabAction = {
        kind: 'restart-or-cleanup',
        owner,
        target: row.tab,
        restartCommand: `els seat <seat> (restart ${target} on desired build with seat identity)`,
        cleanupCommand: `els pane close ${target}`,
      };
      raise.push({
        kind: UNIDENTIFIED_TAB_INCIDENT_KIND,
        key: unidentifiedTabIncidentKey(row.tab),
        tab: row.tab,
        reason: row.detail,
        owner,
        action,
        detail: `${UNIDENTIFIED_TAB_INCIDENT_KIND}: target=${target} · reason=${reason} · owner-action=${action.kind} (${action.restartCommand} | ${action.cleanupCommand})`,
      });
    } else if (!seen.has(row.tab)) {
      resolve.push(row.tab);
    }
  }
  return { raise, resolve };
}

/** One registered non-local host: herdr pseudo-host = skipped rows · down / unconfigured = failed rows · up (or not yet
 *  ready with a readiness probe) = its own SSH catch-up ⊕ local update path with UPDATEALL-PIN-TARGET bounded readiness
 *  retry, checked against exactly the listed panes. `requested` undefined = the count is unknown. Shared by the in-process
 *  engine and the graph's remote node (UPDATE-ALL-GRAPH). */
/** A bounded host tick, checkpointed after every seat. Terminal receipts survive the next tick. */
export async function updateRemoteHost(
  deps: Parameters<typeof updateRemoteStep>[0], host: Parameters<typeof updateRemoteStep>[1], panes: readonly UpdatePane[], desired: string,
  checkpoint?: (out: { rows: UpdateResultRow[]; requested?: number }) => void,
  prior: readonly UpdateResultRow[] = [],
): ReturnType<typeof updateRemoteStep> {
  const policy = loadUpdateAllPolicy();
  const deadline = deps.now() + policy.remoteUpdateTimeoutMs;
  const rows = panes.map(p => prior.find(r => r.tab === p.address && ['updated', 'skipped', 'failed'].includes(r.result))
    ?? { tab: p.address, seat: p.seat ?? '', result: 'waiting' as const, detail: 'carried to next tick', cause: 'remote-seat-carried' });
  let requested = 0, requestedKnown = true;
  let aggregate: UpdateResultRow | undefined;
  let retry: RemoteRetryTrace | undefined;
  const snapshot = () => {
    const result = rows.some(r => r.result === 'failed') ? 'failed' : rows.some(r => r.result === 'waiting') ? 'waiting' : 'updated';
    return { rows: [{ tab: `${host.name}:*`, seat: '', detail: 'bounded seat progress', ...aggregate, result } as UpdateResultRow, ...rows], ...(requestedKnown ? { requested } : {}), ...(retry ? { retry } : {}) };
  };
  if (!panes.length || host.name === HERDR_HOST_NAME || panes.some(p => p.seat === undefined || isOpFaceSeat(p.seat) || (!p.seat && isOpFaceSeat(seatOfFolder(p.cwd)))))
    return updateRemoteStep(deps, host, panes, desired);
  checkpoint?.(snapshot());
  const groups = new Map<string, UpdatePane[]>();
  for (const pane of panes) {
    if (rows.find(r => r.tab === pane.address)?.result !== 'waiting') continue;
    const key = pane.seat || pane.address;
    groups.set(key, [...(groups.get(key) ?? []), pane]);
  }
  for (const group of groups.values()) {
    if (deps.now() + policy.remoteSeatTimeoutMs > deadline) break;
    const out = await updateRemoteStep(deps, host, group, desired);
    if (out.requested === undefined) requestedKnown = false; else requested += out.requested;
    retry = out.retry;
    const summary = out.rows.find(r => r.tab.endsWith(':*'));
    if (!aggregate || summary?.result === 'failed') aggregate = summary;
    for (const row of out.rows.filter(r => !r.tab.endsWith(':*'))) rows[rows.findIndex(r => r.tab === row.tab)] = row;
    checkpoint?.(snapshot());
  }
  return snapshot();
}

async function updateRemoteStep(deps: Pick<UpdateAllDeps, 'remoteUpdate' | 'remoteReady' | 'remoteRetry' | 'progress' | 'every' | 'now' | 'sleep'>,
  host: { readonly name: string; readonly reach: string }, remotePanes: readonly UpdatePane[], desired: string,
): Promise<{ rows: UpdateResultRow[]; requested?: number; retry?: RemoteRetryTrace }> {
  const rows: UpdateResultRow[] = [];
  const policy = loadUpdateAllPolicy();
  const pinnedSha = desired.toLowerCase();
  const maxRemoteAttempts = isPositiveInt(deps.remoteRetry?.maxAttempts) ? deps.remoteRetry.maxAttempts : policy.remoteRetry.maxAttempts;
  const remoteBackoffMs = deps.remoteRetry?.backoffMs && deps.remoteRetry.backoffMs.length !== 0
    ? deps.remoteRetry.backoffMs
    : policy.remoteRetry.backoffMs;
  // REMOTE-UPDATE-TRANSPORT (11-30): `herdr` is this Mac's herdr panes shown as one more host, not a registered SSH host —
  // its panes are not ELS tabs and nothing here can migrate them. Listed as skipped, never a failed remote update.
  if (host.name === HERDR_HOST_NAME) {
    for (const pane of remotePanes) rows.push({ tab: pane.address, seat: pane.seat ?? '', result: 'skipped', detail: 'herdr pane on this Mac — not an ELS tab' });
    return { rows, requested: 0 };
  }
  if (host.reach !== 'up' && (!deps.remoteReady || !deps.remoteUpdate)) {
    rows.push({ tab: `${host.name}:*`, seat: '', result: 'failed', detail: 'remote host unavailable', cause: 'remote-unreachable' });
    for (const pane of remotePanes) rows.push({ tab: pane.address, seat: pane.seat ?? '', result: 'failed', detail: 'remote result unavailable', cause: 'remote-unreachable' });
    return { rows, requested: 0 };
  }
  if (!deps.remoteUpdate) {
    rows.push({ tab: `${host.name}:*`, seat: '', result: 'failed', detail: 'remote update not configured', cause: 'config-error' });
    for (const pane of remotePanes) rows.push({ tab: pane.address, seat: pane.seat ?? '', result: 'failed', detail: 'remote result unavailable', cause: 'config-error' });
    return { rows, requested: 0 };
  }
  let requested = 0; let requestedKnown = true;
  let retry: RemoteRetryTrace | undefined;
  const remoteDeadline = deps.now() + policy.remoteSeatTimeoutMs;
  const remoteSeats = new Set(remotePanes.filter(pane => pane.seat && pane.state !== 'exited').map(pane => pane.seat));
  deps.progress?.(`Remote update requested: ${safe(host.name)} · ${remoteSeats.size} seats awaiting confirmation`);
  const stop = deps.progress ? (deps.every ?? ((callback, ms) => {
    const timer = setInterval(callback, ms); return () => clearInterval(timer);
  }))(() => deps.progress?.(`Remote ${safe(host.name)} · ${remoteSeats.size} seats awaiting confirmation · ${Math.ceil(Math.max(0, remoteDeadline - deps.now()) / 1000)}s remaining`), 30_000) : () => {};
  const retryStates: ('waiting' | 'updated' | 'failed')[] = [];
  let attempt = 0;
  try {
    while (attempt < maxRemoteAttempts) {
      attempt++;
      const needsProbe = !!deps.remoteReady && (host.reach !== 'up' || attempt !== 1);
      if (needsProbe) {
        let ready = false;
        try { ready = await deps.remoteReady!(host); } catch { ready = false; }
        if (!ready) {
          retryStates.push('waiting');
          deps.progress?.(`Remote ${safe(host.name)} waiting: ELS restarting / not ready (attempt ${attempt}/${maxRemoteAttempts})`);
          if (attempt < maxRemoteAttempts) {
            const delay = remoteBackoffMs[Math.min(attempt - 1, remoteBackoffMs.length - 1)] ?? remoteBackoffMs[0]!;
            await deps.sleep(delay);
            continue;
          }
          requestedKnown = false;
          retryStates.push('failed');
          const detail = `remote update retry limit exceeded: ${safe(host.name)} not ready after ${attempt} attempts`;
          rows.push({ tab: `${host.name}:*`, seat: '', result: 'failed', detail, cause: 'retry-limit-exceeded' });
          for (const pane of remotePanes) rows.push({ tab: pane.address, seat: pane.seat ?? '', result: 'failed', detail: 'remote result unavailable', cause: 'retry-limit-exceeded' });
          retry = { host: host.name, attempts: attempt, states: retryStates, finalState: 'failed', cause: 'retry-limit-exceeded' };
          break;
        }
      }
      try {
        const outcome = await deps.remoteUpdate(host, remotePanes, desired);
        const expected = new Set(remotePanes.map(pane => pane.address));
        if (outcome.panes.length !== expected.size || outcome.panes.some(row => !expected.delete(row.tab)) || expected.size !== 0) {
          throw new Error('remote result does not match listed panes');
        }
        if (outcome.result === 'failed' && classifyRemoteError(outcome.detail) === 'transient-readiness') {
          throw new Error(outcome.detail);
        }
        const reqVal = outcome.requested;
        if (typeof reqVal === 'number' && Number.isSafeInteger(reqVal) && reqVal === Math.abs(reqVal)) requested += reqVal;
        else requestedKnown = false;
        const hostCause = outcome.result === 'failed' ? classifyRemoteError(outcome.detail) : undefined;
        rows.push(
          {
            tab: `${host.name}:*`,
            seat: '',
            result: outcome.result,
            detail: outcome.detail,
            ...(outcome.result === 'updated' ? { executedSha: pinnedSha } : {}),
            ...(hostCause ? { cause: hostCause } : {}),
          },
          ...outcome.panes,
        );
        const finalState = outcome.result === 'updated' ? 'updated' : outcome.result === 'waiting' ? 'waiting' : 'failed';
        retryStates.push(finalState);
        retry = { host: host.name, attempts: attempt, states: retryStates, finalState, ...(hostCause ? { cause: hostCause } : {}) };
        break;
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        if (msg.includes('remote seat step timed out')) {
          rows.push({ tab: `${host.name}:*`, seat: '', result: 'waiting', detail: msg });
          for (const pane of remotePanes) rows.push({ tab: pane.address, seat: pane.seat ?? '', result: 'waiting', detail: 'seat step unverified; carried to next tick', cause: 'remote-seat-carried' });
          break;
        }
        const cause = classifyRemoteError(msg);
        if (cause === 'transient-readiness') {
          retryStates.push('waiting');
          if (attempt < maxRemoteAttempts) {
            deps.progress?.(`Remote ${safe(host.name)} waiting: ${safe(msg)} (retry ${attempt}/${maxRemoteAttempts})`);
            const delay = remoteBackoffMs[Math.min(attempt - 1, remoteBackoffMs.length - 1)] ?? remoteBackoffMs[0]!;
            await deps.sleep(delay);
            continue;
          }
          requestedKnown = false;
          retryStates.push('failed');
          const detail = `remote update retry limit exceeded (${attempt}/${maxRemoteAttempts}): ${msg}`;
          rows.push({ tab: `${host.name}:*`, seat: '', result: 'failed', detail, cause: 'retry-limit-exceeded' });
          for (const pane of remotePanes) rows.push({ tab: pane.address, seat: pane.seat ?? '', result: 'failed', detail: 'remote result unavailable', cause: 'retry-limit-exceeded' });
          retry = { host: host.name, attempts: attempt, states: retryStates, finalState: 'failed', cause: 'retry-limit-exceeded' };
          break;
        }
        requestedKnown = false;
        retryStates.push('failed');
        rows.push({ tab: `${host.name}:*`, seat: '', result: 'failed', detail: `remote update failed: ${msg}`, cause });
        for (const pane of remotePanes) rows.push({ tab: pane.address, seat: pane.seat ?? '', result: 'failed', detail: 'remote result unavailable', cause });
        retry = { host: host.name, attempts: attempt, states: retryStates, finalState: 'failed', cause };
        break;
      }
    }
  } finally { stop(); }
  return { rows, ...(requestedKnown ? { requested } : {}), ...(retry ? { retry } : {}) };
}

/** UPDATEALL-PIN-TARGET: situation-board view of remote host / per-tab installed SHA, running build, and build lag (N min). */
export const BUILD_LAG_INCIDENT_KIND = 'remote-build-lag';
export const buildLagIncidentKey = (tab: string): string => `${BUILD_LAG_INCIDENT_KIND}:${tab}`;

export interface RemoteTabLagInput {
  readonly host: string;
  readonly tab: string;
  readonly seat?: string;
  readonly runtime?: string;
  readonly reach: string;
  readonly installedSha?: string | null;
  readonly runningSha?: string | null;
  /** Epoch ms when the host's installed build became newer than this tab's running build. */
  readonly installedAtMs?: number;
  readonly state?: string;
}

export interface RemoteBuildLagRow {
  readonly host: string;
  readonly tab: string;
  readonly seat: string;
  readonly installedSha: string;
  readonly runningSha: string;
  readonly status: 'current' | 'lagging' | 'unknown' | 'unreachable';
  readonly lagMinutes: number | null;
  readonly exceedsThreshold: boolean;
}

export interface RemoteBuildLagIncidentPlan {
  readonly key: string;
  readonly host: string;
  readonly tab: string;
  readonly seat: string;
  readonly lagMinutes: number;
  readonly installedSha: string;
  readonly runningSha: string;
  readonly detail: string;
}

export function computeRemoteBuildLagBoard(
  tabs: readonly RemoteTabLagInput[],
  nowMs: number,
  thresholdMin: number = loadUpdateAllPolicy().buildLag.incidentThresholdMin,
): RemoteBuildLagRow[] {
  const msPerMinute = 60_000; // not-policy: milliseconds per minute
  const nonEln = loadUpdateAllPolicy().nonElnRuntimes;
  const board: RemoteBuildLagRow[] = [];
  for (const tab of tabs) {
    const rt = (tab.runtime ?? '').trim().toLowerCase();
    // Only judge eln TUI tabs (and declared unknown seat tabs); skip all non-eln runtimes/utility shells (watch·board·loops·shell·other).
    if (rt && (nonEln.includes(rt) || (rt !== 'eln' && rt !== 'unknown'))) continue;
    if (!tab.seat && rt !== 'eln') continue;
    const seat = tab.seat ?? '';
    const installedSha = tab.installedSha && SHA.test(tab.installedSha) ? tab.installedSha.toLowerCase() : 'unknown';
    const runningSha = tab.runningSha && SHA.test(tab.runningSha) ? tab.runningSha.toLowerCase() : 'unknown';
    if (tab.reach !== 'up' && tab.reach !== 'local') {
      board.push({ host: tab.host, tab: tab.tab, seat, installedSha, runningSha, status: 'unreachable', lagMinutes: null, exceedsThreshold: false });
      continue;
    }
    if (installedSha === 'unknown' || runningSha === 'unknown' || tab.state === 'unknown') {
      board.push({ host: tab.host, tab: tab.tab, seat, installedSha, runningSha, status: 'unknown', lagMinutes: null, exceedsThreshold: false });
      continue;
    }
    if (installedSha === runningSha) {
      board.push({ host: tab.host, tab: tab.tab, seat, installedSha, runningSha, status: 'current', lagMinutes: 0, exceedsThreshold: false });
      continue;
    }
    if (tab.installedAtMs === undefined || !Number.isFinite(tab.installedAtMs) || nowMs < tab.installedAtMs) {
      board.push({ host: tab.host, tab: tab.tab, seat, installedSha, runningSha, status: 'unknown', lagMinutes: null, exceedsThreshold: false });
      continue;
    }
    const lagMinutes = Math.floor((nowMs - tab.installedAtMs) / msPerMinute);
    board.push({
      host: tab.host,
      tab: tab.tab,
      seat,
      installedSha,
      runningSha,
      status: 'lagging',
      lagMinutes,
      exceedsThreshold: lagMinutes > thresholdMin,
    });
  }
  return board;
}

export function formatRemoteBuildLagBoard(rows: readonly RemoteBuildLagRow[]): string {
  const shortSha = (sha: string): string => (sha === 'unknown' ? 'unknown' : sha.slice(0, 12));
  const lagText = (row: RemoteBuildLagRow): string => (row.lagMinutes === null ? 'unknown' : `${row.lagMinutes}분`);
  const statusText = (row: RemoteBuildLagRow): string => (row.exceedsThreshold ? 'lagging (guardian-incident)' : row.status);
  return [
    '| Host | Tab | Seat | Installed SHA | Running Build | Lag | Status |',
    '|---|---|---|---|---|---|---|',
    ...rows.map(row => `| ${safe(row.host)} | ${safe(row.tab)} | ${safe(row.seat || '-')} | ${shortSha(row.installedSha)} | ${shortSha(row.runningSha)} | ${lagText(row)} | ${statusText(row)} |`),
  ].join('\n');
}

export function remoteBuildLagIncidents(
  rows: readonly RemoteBuildLagRow[],
  thresholdMin: number = loadUpdateAllPolicy().buildLag.incidentThresholdMin,
): { raise: RemoteBuildLagIncidentPlan[]; resolve: string[] } {
  const raise: RemoteBuildLagIncidentPlan[] = [];
  const resolve: string[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    if (!row.tab || seen.has(row.tab)) continue;
    seen.add(row.tab);
    if (row.status === 'lagging' && row.lagMinutes !== null && row.lagMinutes > thresholdMin) {
      raise.push({
        key: buildLagIncidentKey(row.tab),
        host: row.host,
        tab: row.tab,
        seat: row.seat,
        lagMinutes: row.lagMinutes,
        installedSha: row.installedSha,
        runningSha: row.runningSha,
        detail: `${BUILD_LAG_INCIDENT_KIND}: host=${safe(row.host)} · tab=${safe(row.tab)} · seat=${safe(row.seat || '-')} · installed=${row.installedSha.slice(0, 12)} · running=${row.runningSha.slice(0, 12)} · lag=${row.lagMinutes}분 (>${thresholdMin}분)`,
      });
    } else if (row.status === 'current') {
      resolve.push(row.tab);
    }
  }
  return { raise, resolve };
}

type RemoteErrorClass = 'config-error' | 'incomplete-receipt' | 'transient-readiness' | 'remote-failed';

function classifyRemoteError(message: string): RemoteErrorClass {
  if (/not configured|SSH HostName differs|known_hosts|invalid rail actor|remote OP seat|remote path must be absolute/i.test(message)) {
    return 'config-error';
  }
  if (/does not match listed panes|pane receipt incomplete|invalid remote pane receipt|unexpected remote pane|desired\/install\/result mismatch|invalid remote installed-build/i.test(message)) {
    return 'incomplete-receipt';
  }
  if (/result unavailable|receipt absent|not ready|restarting|temporarily unavailable/i.test(message)) {
    return 'transient-readiness';
  }
  return 'remote-failed';
}

export interface UpdateAllResult {
  readonly ok: boolean;
  readonly rows: UpdateResultRow[];
  readonly reason?: string;
  readonly requested?: number;
  /** The approved SHA A pinned at run start (never mutated mid-run). */
  readonly pinnedSha?: string;
  /** Coalesced single follow-up catch-up request when a newer SHA B appeared during the A run. */
  readonly followUpCatchUp?: FollowUpCatchUpRecord;
  /** Remote bounded retry traces for readiness/backoff observation. */
  readonly remoteRetries?: RemoteRetryTrace[];
  /** UPDATE-ALL-GRAPH: seats still at their turn boundary at the deadline — the graph's trigger resumes them. */
  readonly waits?: Record<string, CarriedWait>;
}

export function livePaneRows(deps: UpdateAllDeps, pane: UpdatePane, seats: readonly UpdateSeatRow[]) {
  // OP P1 #134152 (ELS-UPDATE-ALL-SECOND-RUN-OWNERPID): a second update-all run after a migration
  // finds the seat TUI relaunched as a child under the pane, so the pane covers the seat row when
  // the ownerPid is the pane pid or an ancestor-chain walk from ownerPid reaches the pane pid.
  // No process table means exact-pid matching only.
  const paneCoversOwner = (ownerPid: number, panePid: number): boolean => {
    if (ownerPid === panePid) return true;
    const tree = deps.processTree?.();
    if (!tree) return false;
    const seen = new Set<number>([ownerPid]);
    let parent = tree.get(ownerPid);
    const initPid = 1;
    while (parent !== undefined && parent > initPid && !seen.has(parent)) {
      if (parent === panePid) return true;
      seen.add(parent);
      parent = tree.get(parent);
    }
    return false;
  };
  // SEAT-IDENTITY-WITHOUT-SEAT-STATE ⓒ (11-30 HAND-03·04·11·13·16): a live TUI in this pane whose row carries no seat (it booted
  // when identity still needed the seat-state folder) is named by its own folder (identity door · env-free).
  return isPositiveInt(pane.pid)
    ? seats.filter(row => row.kind === 'tui' && row.alive && row.workdir === pane.cwd && paneCoversOwner(row.ownerPid, pane.pid!)) : [];
}

export function inferredPaneSeat(live: readonly UpdateSeatRow[]): string {
  const named = [...new Set(live.map(row => row.seat || seatOfFolder(row.workdir ?? '') || ''))];
  return named.length === 1 ? named[0]! : '';
}

/** A request returning "waiting" only means the running TUI accepted the turn-boundary wait. */
export async function updateAllElsTabs(deps: UpdateAllDeps): Promise<UpdateAllResult> {
  const policy = loadUpdateAllPolicy();
  const nonElnRuntimes = policy.nonElnRuntimes;
  const declaredRuntimeOf = (seat: string): string | undefined => {
    const raw = deps.seatRuntime?.(seat)?.trim().toLowerCase();
    return raw && raw.length !== 0 ? raw : undefined;
  };
  const sender = deps.sender();
  if (!sender || (!isOpFaceSeat(sender) && sender !== 'RES-INFRA')) return { ok: false, rows: [], reason: 'operator-seat-required' };
  const approved = deps.expectedDesired;
  if (approved !== undefined && (!SHA.test(approved) || deps.target().desired?.toLowerCase() !== approved.toLowerCase()))
    return { ok: false, rows: [], reason: 'approved-desired-changed' };
  await deps.prepare?.();
  const { desired, installed } = deps.target();
  if (approved !== undefined && desired?.toLowerCase() !== approved.toLowerCase())
    return { ok: false, rows: [], reason: 'approved-desired-changed' };
  if (!desired || !installed || !SHA.test(desired) || !SHA.test(installed) || desired.toLowerCase() !== installed.toLowerCase())
    return { ok: false, rows: [], reason: 'desired-build-not-installed' };
  const pinnedSha = desired.toLowerCase();
  const listed = await deps.list();
  if (!Array.isArray(listed.panes) || !Array.isArray(listed.hosts)) return { ok: false, rows: [], reason: 'invalid-els-list' };
  const listing = deps.localOnly && deps.onlyTabs ? { ...listed, panes: listed.panes.filter(p => deps.onlyTabs!.includes(p.address.slice(p.address.indexOf(':') + 1))) } : listed;
  if (!deps.localOnly && (listing.hostsProblem || listing.rejectedHosts?.length)) return { ok: false, rows: [], reason: 'els-host-registry-invalid' };
  if (!listing.hosts.some(host => host.reach === 'local')) return { ok: false, rows: [], reason: 'local-els-owner-unavailable' };
  const seats = deps.seats(); // A failed ledger read must throw; an empty result is only a confirmed empty ledger.
  const rows: UpdateResultRow[] = [];
  const verifiedElnRows = new Set<number>();
  const remoteRetries: RemoteRetryTrace[] = [];
  let observedNextTarget: { readonly desired?: string; readonly installed?: string } | undefined;
  const observeTargetDrift = (current: { readonly desired: string | undefined; readonly installed: string | undefined }): boolean => {
    const drifted = current.desired?.toLowerCase() !== pinnedSha || current.installed?.toLowerCase() !== pinnedSha;
    if (drifted) observedNextTarget = { desired: current.desired, installed: current.installed };
    return drifted;
  };
  let requested = 0; let requestedKnown = true;
  const pending = new Map<string, {
    rowId: string;
    tab: string;
    oldPid: number;
    oldStartedAt?: number;
    oldBuild: string;
    sessionId: string;
    stateHash?: string;
    wasIdle: boolean;
    cwd: string;
    rowIndexes: number[];
  }>();
  const deferred: Record<string, CarriedWait> = {};
  const waitsOf = (): Record<string, CarriedWait> => ({ ...deferred, ...Object.fromEntries([...pending].map(([seat, w]) => [seat, { tab: w.tab, rowId: w.rowId,
    ownerPid: w.oldPid, ...(w.oldStartedAt !== undefined ? { startedAt: w.oldStartedAt } : {}), oldBuild: w.oldBuild, sessionId: w.sessionId, cwd: w.cwd }])) });
  const noteWaits = (): void => { try { deps.onWaits?.(waitsOf()); } catch { /* the returned waits are the record */ } };
  const seen = new Map<string, { expected: SeatControlExpected; request: { status: string; reason?: string } }>();
  for (const pane of listing.panes) {
    if (!pane || typeof pane.address !== 'string' || typeof pane.host !== 'string' || typeof pane.reach !== 'string' || typeof pane.state !== 'string' || typeof pane.cwd !== 'string')
      return { ok: false, rows: [], reason: 'invalid-els-pane' };
    if (!listing.hosts.some(host => host.name === pane.host)) return { ok: false, rows: [], reason: 'unregistered-els-pane-host' };
  }
  for (const host of listing.hosts) {
    if (!host || typeof host.name !== 'string' || typeof host.reach !== 'string') return { ok: false, rows: [], reason: 'invalid-els-host' };
  }
  if (!deps.localOnly) for (const name of listing.noElsUrlHosts ?? []) {
    rows.push({ tab: `${name}:*`, seat: '', result: 'skipped', detail: 'no els url' });
  }
  if (deps.remoteRows && !deps.localOnly) {
    rows.push(...deps.remoteRows.rows);
    if (deps.remoteRows.requested === undefined) requestedKnown = false; else requested += deps.remoteRows.requested;
  } else for (const host of listing.hosts) {
    if (host.reach === 'local' || deps.localOnly) continue;
    const outcome = await updateRemoteHost(deps, host, listing.panes.filter(pane => pane.host === host.name), desired);
    rows.push(...outcome.rows);
    if (outcome.requested === undefined) requestedKnown = false; else requested += outcome.requested;
    if (outcome.retry) remoteRetries.push(outcome.retry);
  }
  const liveRowsOf = (pane: UpdatePane) => livePaneRows(deps, pane, seats);
  const requestPane = async (pane: UpdatePane): Promise<void> => {
    let seat = pane.seat ?? '';
    const index = rows.length;
    if (pane.reach !== 'local') return;
    if (pane.state === 'exited') { rows.push({ tab: pane.address, seat, result: 'skipped', detail: 'exited' }); return; }
    // RAIL-UPDATE-RC-SEMANTICS: identify `loop view <agent>` tabs (e.g. SUP loop views) before seatless/unidentified
    // checks and restart them onto the newly installed build so old loop views do not linger or trigger false failures.
    // WATCHED-TAB-WAITS: a person who has this tab open (any pane of it) and used it lately keeps it as it is; the next wave asks again.
    const quietMs = Math.max(0, deps.now() - Math.max(-Infinity, ...listing.panes.filter(p => p.reach === 'local' && (p === pane || (!!pane.tab && p.tab === pane.tab))).map(p => p.personAt ?? -Infinity)));
    const watched = !!deps.deferBusy && quietMs < loadUpdateAllPolicy().watchedTabQuietMs;
    const watchedDetail = `A person has this tab open, last used ${Math.floor(quietMs / 60_000)} min ago`;
    const loopAgent = loopViewAgentOf(pane.command) ?? (pane.kind === 'loop' ? (pane.seat || pane.title || undefined) : undefined);
    if (loopAgent) {
      const viewIsCurrent = pane.build?.age === 'current' || pane.build?.sha?.toLowerCase() === pinnedSha;
      if (viewIsCurrent) {
        rows.push({
          tab: pane.address,
          seat: loopAgent,
          runtime: 'loop',
          result: 'updated',
          detail: `${pinnedSha.slice(0, 12)} · loop view already current`,
          executedSha: pinnedSha,
          replaceMode: 'already-current',
        });
        return;
      }
      if (watched) {
        rows.push({ tab: pane.address, seat: loopAgent, runtime: 'loop', result: 'skipped', detail: watchedDetail, cause: 'turn-boundary-deferred' });
        return;
      }
      if (!deps.restartLoopView) {
        rows.push({
          tab: pane.address,
          seat: loopAgent,
          runtime: 'loop',
          result: 'skipped',
          detail: `loop view (${safe(loopAgent)}) — restart port unavailable`,
          cause: 'loop-view',
        });
        return;
      }
      let restarted: { ok: boolean; detail?: string };
      try { restarted = await deps.restartLoopView({ pane, agent: loopAgent, desired: pinnedSha }); }
      catch (error) { restarted = { ok: false, detail: error instanceof Error ? error.message : String(error) }; }
      if (restarted.ok) {
        rows.push({
          tab: pane.address,
          seat: loopAgent,
          runtime: 'loop',
          result: 'updated',
          detail: `${pinnedSha.slice(0, 12)} · loop view restarted${restarted.detail ? ` (${safe(restarted.detail)})` : ''}`,
          executedSha: pinnedSha,
        });
      } else {
        rows.push({
          tab: pane.address,
          seat: loopAgent,
          runtime: 'loop',
          result: 'failed',
          detail: `loop view restart failed: ${safe(restarted.detail ?? 'unknown')}`,
          cause: 'loop-view-restart-failed',
        });
      }
      return;
    }
    if (nonElnRuntimes.includes(pane.kind ?? '')) {
      rows.push({ tab: pane.address, seat, runtime: pane.kind, result: 'skipped', detail: `${pane.kind} tab, uses new install on next command` });
      return;
    }
    const declaredRt = seat ? declaredRuntimeOf(seat) : undefined;
    const hasLiveElnForPane = liveRowsOf(pane).length !== 0
      || seats.some(row => row.kind === 'tui' && row.alive && !!seat && row.seat === seat && row.workdir === pane.cwd);
    // Federation-declared non-eln runtimes (agy · claude · codex · grok · shell) are skipped cleanly when no live eln TUI runs;
    // eln and unknown are NEVER misclassified as non-eln skipped.
    if (declaredRt && nonElnRuntimes.includes(declaredRt) && !hasLiveElnForPane) {
      rows.push({ tab: pane.address, seat, runtime: declaredRt, result: 'skipped', detail: `federation runtime ${safe(declaredRt)} — non-eln skipped` });
      return;
    }
    // UPDATE-ALL-NON-ELN-RUNTIME (12-01 01:49 · HAND-AGY-1·2·3): a tab running another runtime (agy · kind other) with no live eln
    // TUI behind it has nothing to migrate — skipped, never «live TUI missing», unless federation declares eln or unknown.
    if (pane.kind && !['eln', 'pty'].includes(pane.kind) && declaredRt !== 'eln' && declaredRt !== 'unknown' && !hasLiveElnForPane) {
      rows.push({ tab: pane.address, seat, runtime: pane.kind, result: 'skipped', detail: `runtime ${safe(pane.kind)} — not an eln TUI` }); return;
    }
    if (!seat) {
      const live = liveRowsOf(pane);
      seat = inferredPaneSeat(live);
      if (seat && retired?.has(seat.trim().toUpperCase())) {
        rows.push({ tab: pane.address, seat, result: 'skipped', detail: 'seat retired' });
        return;
      }
      // An eln TUI not on the desired build that no fact names is listed (row + summary line), never skipped silently — but it is
      // not a failed update (12-01 01:49: 14 such tabs turned a good rail into rc 1). It is escalated as `unidentified-tab-stale`
      // to GUARDIAN for restart or cleanup; update-all itself never deletes or restarts it, and the rc stays 0.
      const liveIsCurrent = pane.build?.age === undefined && live.length !== 0
        && live.every(row => row.build?.source === 'installed' && row.build.sha.toLowerCase() === pinnedSha);
      if (!seat && (live.length !== 0 || pane.kind === 'eln') && pane.build?.age !== 'current' && !liveIsCurrent) {
        const buildSha = pane.build?.sha ?? live[0]?.build?.sha ?? 'unknown';
        rows.push({ tab: pane.address, seat: '', runtime: 'eln', result: 'skipped', detail: `unidentified tab — eln TUI with no seat identity on build ${buildSha.slice(0, 12)} (desired ${pinnedSha.slice(0, 12)})` }); return;
      }
      if (!seat) { rows.push({ tab: pane.address, seat, result: 'skipped', detail: 'not a seat tab' }); return; }
    }
    if (!SEAT.test(seat)) { rows.push({ tab: pane.address, seat, result: 'failed', detail: 'invalid seat identity' }); return; }
    if (!isPositiveInt(pane.pid)) { rows.push({ tab: pane.address, seat, result: 'failed', detail: 'pane process identity unavailable' }); return; }
    if (!authorizeSeatControl({ sender, target: seat, sameHost: true })) { rows.push({ tab: pane.address, seat, result: 'failed', detail: 'seat control denied' }); return; }
    let matches = liveRowsOf(pane).filter(row => row.seat === seat);
    if (matches.length === 0) {
      const seatless = liveRowsOf(pane).filter(row => !row.seat && seatOfFolder(row.workdir ?? '') === seat);
      if (seatless.length === 1) {
        if (!deps.stampSeat?.(seatless[0]!.id, seat)) { rows.push({ tab: pane.address, seat, result: 'failed', detail: `seat not registered on its TUI row (${seatless[0]!.id}) — restart ${seat}` }); return; }
        deps.progress?.(`Seat registered: ${safe(seat)} · ${safe(seatless[0]!.id)} (booted without a seat identity)`);
        matches = [{ ...seatless[0]!, seat }];
      }
    }
    if (matches.length !== 1) {
      rows.push({
        tab: pane.address,
        seat,
        ...(declaredRt === 'eln' || declaredRt === 'unknown' ? { runtime: declaredRt } : {}),
        result: 'failed',
        detail: matches.length !== 0 ? 'ambiguous seat' : 'live TUI missing',
        cause: matches.length !== 0 ? 'ambiguous-seat' : 'live-tui-missing',
      });
      return;
    }
    verifiedElnRows.add(index);
    const old = matches[0]!;
    if (!old.sessionId) { rows.push({ tab: pane.address, seat, result: 'failed', detail: 'session identity unavailable' }); return; }
    // UPDATE-ALL-SKIP-CURRENT (11-26 · hands rebooted twice per rail): a TUI that already runs the desired install is not
    // migrated again.
    if (old.build?.source === 'installed' && old.build.sha.toLowerCase() === pinnedSha) {
      rows.push({
        tab: pane.address,
        seat,
        result: 'updated',
        detail: pinnedSha.slice(0, 12),
        executedSha: pinnedSha,
        verifiedSessionId: old.sessionId,
        replaceMode: 'already-current',
      });
      return;
    }
    const expected = { id: old.id, ownerPid: old.ownerPid, sessionId: old.sessionId, workdir: pane.cwd };
    const prior = seen.get(seat);
    if (prior && (prior.expected.id !== expected.id || prior.expected.ownerPid !== expected.ownerPid
      || prior.expected.sessionId !== expected.sessionId || prior.expected.workdir !== expected.workdir)) {
      rows.push({ tab: pane.address, seat, result: 'failed', detail: 'ambiguous seat target' }); return;
    }
    let request = prior?.request;
    // UPDATE-ALL-GRAPH: an earlier tick already asked this exact TUI (same row · pid · session · folder) — wait on, never ask twice.
    const carried = deps.carried?.[seat];
    const alreadyAsked = carried && !carried.unrequested && carried.rowId === expected.id && carried.ownerPid === expected.ownerPid
      && carried.sessionId === expected.sessionId && carried.cwd === expected.workdir;
    if (deps.deferBusy && (watched || old.busy || old.turnState === 'busy' || pane.state !== 'idle') && !request && !alreadyAsked) {
      deferred[seat] = { unrequested: true, tab: pane.address, rowId: old.id, ownerPid: old.ownerPid,
        oldBuild: old.build?.sha ?? 'unknown', sessionId: old.sessionId, cwd: pane.cwd };
      rows.push({ tab: pane.address, seat, result: 'waiting', detail: watched ? watchedDetail : 'Busy turn', cause: 'turn-boundary-deferred' });
      noteWaits();
      return;
    }
    if (!request && alreadyAsked) {
      request = { status: 'success', reason: 'waiting' };
      seen.set(seat, { expected, request });
      deps.progress?.(`Migration carried from an earlier tick: ${safe(pane.address)} · ${safe(seat)}`);
    } else if (!request) deps.progress?.(`Migration requested: ${safe(pane.address)} · ${safe(seat)}`);
    if (!request) {
      // OP P0 #133752 ② + UPDATEALL-PIN-TARGET: if a newer SHA B appears before starting another seat's migration,
      // do not start migrating it onto stale A — leave it waiting for the coalesced follow-up catch-up to B,
      // while never revoking already-verified A rows.
      if (observeTargetDrift(deps.target())) {
        rows.push({ tab: pane.address, seat, result: 'waiting', detail: 'desired-build-changed', cause: 'follow-up-catch-up-pending' });
        return;
      }
      requested++;
      try { request = await deps.migrate(seat, expected); }
      catch (error) { request = { status: 'failed', reason: error instanceof Error ? error.message : String(error) }; }
      seen.set(seat, { expected, request });
    }
    if (request.status !== 'success' || (request.reason !== 'waiting' && request.reason !== 'accepted')) {
      rows.push({ tab: pane.address, seat, result: 'failed', detail: request.reason ?? request.status, cause: 'migrate-refused' }); return;
    }
    const wasIdle = pane.state === 'idle' && old.busy !== true && request.reason === 'accepted';
    rows.push({
      tab: pane.address,
      seat,
      result: 'waiting',
      detail: wasIdle ? 'in-place idle replacement pending' : 'turn boundary or restart pending',
    });
    const item = pending.get(seat);
    if (item) item.rowIndexes.push(index);
    else {
      pending.set(seat, {
        rowId: old.id,
        tab: pane.address,
        oldPid: old.ownerPid,
        oldStartedAt: old.startedAt,
        oldBuild: old.build?.sha ?? 'unknown',
        sessionId: old.sessionId,
        stateHash: old.stateHash,
        wasIdle,
        cwd: pane.cwd,
        rowIndexes: [index],
      });
      noteWaits();
    }
  };
  // OP and its acting seat are never down together: OP waits until the acting seat's own migration is verified.
  const retired = deps.retiredSeats?.();
  const deferredOp: UpdatePane[] = [];
  for (const pane of listing.panes) {
    const before = rows.length;
    if (pane.reach === 'local' && pane.state !== 'exited' && isTriggersMonitor(pane)) {
      rows.push({ tab: pane.address, seat: pane.seat ?? '', result: 'skipped',
        detail: 'read-only triggers monitor', cause: 'triggers-monitor' });
    } else if (pane.reach === 'local' && pane.state !== 'exited' && pane.seat && retired?.has(pane.seat.trim().toUpperCase())
      && !nonElnRuntimes.includes(pane.kind ?? '')) {
      rows.push({ tab: pane.address, seat: pane.seat, result: 'skipped', detail: 'seat retired' });
    } else if (deps.baton && isOpFaceSeat(pane.seat) && pane.reach === 'local' && pane.state !== 'exited'
      && !nonElnRuntimes.includes(pane.kind ?? '')) {
      deferredOp.push(pane);
    } else {
      await requestPane(pane);
    }
    for (const row of rows.slice(before)) if (row.result === 'failed' || row.result === 'skipped')
      deps.progress?.(`Seat ${row.result === 'failed' ? 'fail' : 'skipped'}: ${safe(row.seat || '-')} · ${safe(row.tab)} (${safe(row.detail)})`);
  }
  const skipOp = async (why: string): Promise<void> => {
    for (const pane of deferredOp.splice(0)) rows.push({ tab: pane.address, seat: 'OP', result: 'waiting', detail: `OP not restarted this wave: ${why}` });
    try { await deps.baton?.skip(why); } catch { /* the skip row is the record */ }
  };
  // UPDATE-ALL-REMOTE-NO-TURN-WAIT: a remote `--local-only` child answers inside its parent's SSH budget — its idle restarts get the
  // short verify window, never the 30-min orchestrator default (12-17 minim5: the child waited on busy hand tabs past the parent's 480 s).
  const timeoutMs = deps.timeoutMs ?? (deps.localOnly ? loadUpdateAllPolicy().remoteLocalVerifyMs : DEFAULT_TIMEOUT_MS);
  const patienceAt = deps.now() + Math.min(BATON_PATIENCE_MS, Math.floor(timeoutMs / 3));
  const startOp = async (current: readonly UpdateSeatRow[]): Promise<void> => {
    const baton = deps.baton!;
    const candidates = [baton.acting, ...(baton.fallbacks ?? []).filter(seat => seat !== baton.acting && seat !== 'OP')];
    // Healthy = not restarting, no failed/waiting row, and a live eln TUI row (or a live codex/claude/grok local pane).
    const healthy = (seat: string): boolean => !retired?.has(seat.toUpperCase()) && !pending.has(seat)
      && !rows.some(row => row.seat === seat && !row.tab.endsWith(':*') && (row.result === 'failed' || row.result === 'waiting'))
      && (current.some(row => row.kind === 'tui' && row.alive && row.seat === seat)
        || listing.panes.some(pane => pane.seat === seat && pane.reach === 'local' && pane.state !== 'exited'
          && ['codex', 'claude', 'grok'].includes(pane.kind ?? '')));
    // The designated seat restarting gets the patience window first; then any healthy candidate may hold the lease.
    if (pending.has(baton.acting) && deps.now() < patienceAt) return;
    const chosen = candidates.find(healthy);
    if (!chosen) {
      if (candidates.some(seat => pending.has(seat))) return; // a candidate is still restarting: keep waiting
      await skipOp('acting-unhealthy'); return;
    }
    const oldPids = current.filter(row => row.kind === 'tui' && isOpFaceSeat(row.seat)).map(row => row.ownerPid);
    let handed: { ok: boolean; reason?: string };
    try { handed = await baton.hand(`update-all migration to ${pinnedSha.slice(0, 12)}`, oldPids, chosen); }
    catch (error) { handed = { ok: false, reason: error instanceof Error ? error.message : String(error) }; }
    const ambiguousIdentity = !handed.ok && /ambiguous identity/i.test(handed.reason ?? '');
    if (!handed.ok && !ambiguousIdentity) { await skipOp(`acting-unhealthy (hand refused: ${safe(handed.reason ?? 'unknown')})`); return; }
    if (handed.ok) {
      deps.progress?.(`OP lease handed to ${safe(chosen)}${chosen === baton.acting ? '' : ` (fallback: ${safe(baton.acting)} ${pending.has(baton.acting) ? 'still restarting' : 'unhealthy'})`} · migrating OP`);
    } else {
      // Acting seat is already verified healthy; when the caller's socket credential is ambiguous, still restart OP instead of leaving it on an old build.
      deps.progress?.(`OP baton hand refused (${safe(handed.reason ?? 'ambiguous identity')}); migrating OP with ${safe(chosen)} healthy`);
    }
    for (const pane of deferredOp.splice(0)) await requestPane(pane);
    if (handed.ok && !pending.has('OP')) { try { await baton.giveBack('OP migration was not started'); } catch { /* lease expires on its own */ } }
  };
  // UPDATE-ALL-REMOTE-NO-TURN-WAIT: on a remote `--local-only` child a tab in a turn is not waited for — its migration is already
  // requested (it restarts at its own turn boundary), the row says «waiting» now and the next wave verifies it.
  if (deps.localOnly) {
    for (const [seat, wait] of [...pending]) {
      if (wait.wasIdle) continue;
      for (const index of wait.rowIndexes)
        rows[index] = { ...rows[index]!, result: 'waiting', detail: 'turn boundary: migration requested — the next wave verifies', cause: 'turn-boundary-deferred', replaceMode: 'turn-boundary' };
      pending.delete(seat);
    }
    noteWaits();
  }
  const deadline = deps.now() + timeoutMs;
  // OP alone may run past the deadline (bounded) while its baton or its own restart is unresolved.
  const opDeadline = deadline + Math.min(BATON_EXTRA_MS, Math.floor(timeoutMs * 2 / 3));
  const opUnresolved = (): boolean => !!deps.baton && (deferredOp.length !== 0 || pending.has('OP'));
  let extendedNoted = false;
  let nextProgress = deps.now() + 30_000;
  while ((pending.size !== 0 || deferredOp.length !== 0) && (deps.now() < deadline || (opUnresolved() && deps.now() < opDeadline))) {
    if (!extendedNoted && deps.now() >= deadline) {
      extendedNoted = true;
      deps.progress?.(`Deadline reached; OP keeps waiting up to ${Math.ceil((opDeadline - deps.now()) / 1000)}s more for its baton`);
    }
    let current: readonly UpdateSeatRow[];
    try { await deps.sleep(1_000); current = deps.seats(); }
    catch (error) {
      const detail = `verification failed: ${error instanceof Error ? error.message : String(error)}`;
      for (const wait of pending.values()) for (const index of wait.rowIndexes)
        rows[index] = { ...rows[index]!, result: 'failed', detail, cause: 'verification-failed' };
      pending.clear();
      noteWaits();
      break;
    }
    for (const [seat, wait] of pending) {
      const candidates = current.filter(row => row.kind === 'tui' && row.alive && row.seat === seat && row.workdir === wait.cwd);
      if (candidates.length !== 1) continue;
      const next = candidates[0]!;
      // ELS-UPDATE-ALL-REMAINING-STUCK: exec-in-place restarts keep the pid (src/tui/exec-in-place.ts), so a
      // same-pid row counts as restarted when it re-registered later than the row the request was made against.
      const restarted = next.ownerPid !== wait.oldPid
        || (wait.oldStartedAt !== undefined && next.startedAt !== undefined && next.startedAt > wait.oldStartedAt);
      const statePreserved = wait.stateHash === undefined || next.stateHash === wait.stateHash;
      if (!restarted || next.sessionId !== wait.sessionId || !statePreserved || next.build?.source !== 'installed'
        || next.build.sha.toLowerCase() !== pinnedSha) continue;
      let detail = pinnedSha.slice(0, 12);
      if (isOpFaceSeat(seat) && deps.baton) {
        let back = false;
        try { back = await deps.baton.giveBack(`update-all: new OP ${next.ownerPid} on ${pinnedSha.slice(0, 12)}`); } catch { back = false; }
        detail += back ? ' · baton returned' : ' · baton return pending';
      }
      const replaceMode = wait.wasIdle ? 'in-place-idle' : 'turn-boundary';
      for (const index of wait.rowIndexes) {
        rows[index] = {
          ...rows[index]!,
          result: 'updated',
          detail,
          executedSha: pinnedSha,
          verifiedSessionId: next.sessionId,
          replaceMode,
        };
      }
      deps.progress?.(`Seat done: ${safe(seat)} · ${safe(wait.oldBuild.slice(0, 12))}→${pinnedSha.slice(0, 12)}`);
      pending.delete(seat);
      noteWaits();
    }
    if (deferredOp.length !== 0) await startOp(current);
    const now = deps.now();
    if (pending.size !== 0 && now >= nextProgress) {
      deps.progress?.(`Remaining seats: ${pending.size} · ${Math.ceil(Math.max(0, deadline - now) / 1000)}s remaining`);
      nextProgress = now + 30_000;
    }
  }
  if (pending.size !== 0) deps.progress?.(`Stragglers at deadline: ${[...pending].map(([seat, wait]) => `${safe(seat)} (still ${safe(wait.oldBuild.slice(0, 12))})`).join(', ')}`);
  for (const wait of pending.values()) for (const index of wait.rowIndexes)
    rows[index] = { ...rows[index]!, result: 'waiting', detail: 'deadline; turn or restart unverified', cause: 'unverified-timeout' };
  if (deferredOp.length && deps.carryDeferredOp) {
    for (const pane of deferredOp.splice(0)) rows.push({ tab: pane.address, seat: 'OP', result: 'waiting', detail: 'OP waits for its acting seat — next update-all tick' });
  } else if (deferredOp.length !== 0) await skipOp('acting-unhealthy (deadline before the acting seat was verified)');
  for (let index = 0; index < rows.length; index++) {
    const pane = listing.panes.find(p => p.address === rows[index]!.tab);
    if (pane && !rows[index]!.runtime) {
      const declaredRt = rows[index]!.seat ? declaredRuntimeOf(rows[index]!.seat) : undefined;
      rows[index] = {
        ...rows[index]!,
        runtime: verifiedElnRows.has(index)
          ? 'eln'
          : declaredRt === 'eln'
            ? 'eln'
            : declaredRt === 'unknown'
              ? 'unknown'
              : pane.kind === 'pty'
                ? 'unknown'
                : pane.kind,
      };
    }
  }
  // UPDATEALL-PIN-TARGET: check final target after verifying A. If a newer SHA B appeared during migration,
  // NEVER overwrite already-verified A rows with failed; instead bind ONE coalesced follow-up catch-up request for B.
  observeTargetDrift(deps.target());
  let followUpCatchUp: FollowUpCatchUpRecord | undefined;
  if (observedNextTarget) {
    const req: FollowUpCatchUpRequest = {
      fromSha: pinnedSha,
      toDesired: observedNextTarget.desired,
      toInstalled: observedNextTarget.installed,
      reason: 'target-changed-during-migration',
    };
    let cbDetail: string | undefined;
    if (deps.requestFollowUpCatchUp) {
      try {
        const res = await deps.requestFollowUpCatchUp(req);
        cbDetail = res?.detail;
      } catch (error) {
        cbDetail = `follow-up request failed: ${error instanceof Error ? error.message : String(error)}`;
      }
    }
    followUpCatchUp = {
      fromSha: pinnedSha,
      toDesired: observedNextTarget.desired,
      toInstalled: observedNextTarget.installed,
      requested: true,
      coalescedCount: 1,
      ...(cbDetail ? { detail: cbDetail } : {}),
    };
    const nextLabel = (observedNextTarget.desired ?? observedNextTarget.installed ?? 'unknown').slice(0, 12);
    deps.progress?.(`Follow-up catch-up coalesced once: ${pinnedSha.slice(0, 12)}→${nextLabel}`);
  }
  const hasVerifiedUpdate = rows.some(row => row.result === 'updated');
  const allSkippedOnly = rows.length !== 0 && rows.every(row => row.result === 'skipped' || row.cause === 'turn-boundary-deferred');
  const noFailedRows = rows.every(row => row.result !== 'failed');
  const allRemoteHostsUpdated = rows.every(row => !row.tab.endsWith(':*') || row.result === 'updated' || row.result === 'skipped');
  return {
    ok: (hasVerifiedUpdate || allSkippedOnly) && noFailedRows && allRemoteHostsUpdated,
    rows,
    pinnedSha,
    ...(requestedKnown ? { requested } : {}),
    ...(followUpCatchUp ? { followUpCatchUp } : {}),
    ...(remoteRetries.length !== 0 ? { remoteRetries } : {}),
    ...(pending.size || Object.keys(deferred).length ? { waits: waitsOf() } : {}),
    ...(rows.length === 0 ? { reason: 'no-tabs' } : {}),
  };
}
