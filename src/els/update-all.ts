/** Gracefully move ELS seat tabs on this host and explicitly pinned remote hosts. */
import { authorizeSeatControl } from '../seat/seat-control.js';
import type { SeatControlExpected } from '../cli/seat-control-cli.js';
import { seatOfFolder } from '../seat/seat-identity.js';
import { HERDR_HOST_NAME } from './herdr-host.js';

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
}

export interface UpdateResultRow {
  readonly tab: string;
  readonly seat: string;
  readonly result: 'updated' | 'waiting' | 'failed' | 'skipped';
  readonly detail: string;
  readonly runtime?: string;
}

export interface UpdateAllDeps {
  readonly sender: () => string | null;
  readonly expectedDesired?: string;
  /** The CLI's guarded installation and human approval, before any target or pane work. */
  readonly prepare?: () => Promise<void>;
  readonly target: () => { desired: string | undefined; installed: string | undefined };
  readonly list: () => Promise<{ panes: readonly UpdatePane[]; hosts: readonly { name: string; reach: string }[];
    hostsProblem?: string; rejectedHosts?: readonly string[] }>;
  readonly seats: () => readonly UpdateSeatRow[];
  /** pid → ppid snapshot of this host's process table. After a turn-boundary migration the live TUI
   * is a descendant of the pane pid, so exact ownerPid === pane.pid misses it (OP #134152). */
  readonly processTree?: () => ReadonlyMap<number, number> | undefined;
  /** Must call the existing seat-control migrate door, not write to a pane. */
  readonly migrate: (seat: string, expected: SeatControlExpected) => Promise<{ status: string; reason?: string }>;
  /** SEAT-IDENTITY-WITHOUT-SEAT-STATE: register the seat on a live TUI row that booted without one (compare-and-set ·
   *  true = written). Absent = such a row is reported, never migrated. */
  readonly stampSeat?: (rowId: string, seat: string) => boolean;
  /** One pinned remote host runs its own local update path and returns rows for its exact listed panes. */
  readonly remoteUpdate?: (host: { readonly name: string; readonly reach: string }, panes: readonly UpdatePane[], desired: string) => Promise<{
    readonly result: UpdateResultRow['result']; readonly detail: string; readonly panes: readonly UpdateResultRow[]; readonly requested?: number;
  }>;
  readonly progress?: (message: string) => void;
  /** Injectable interval for deterministic remote-wait simulations. */
  readonly every?: (callback: () => void, ms: number) => () => void;
  readonly sleep: (ms: number) => Promise<void>;
  readonly now: () => number;
  /** ELS-BATON-AUTO-ON-RESTART (대표 11-24): OP never goes down with its acting seat. With this port, OP migrates
   * only after the acting seat is migrated and alive, and only after the OP lease was handed to it. */
  readonly baton?: UpdateBatonPort;
  readonly timeoutMs?: number;
  /** Remote child only: the SSH parent owns federation; this invocation may see this host alone. */
  readonly localOnly?: boolean;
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

/** Preview uses self-reported build metadata; missing information is never counted as zero. */
export function updatePreview(listing: { panes: readonly UpdatePane[]; hosts: readonly { name: string; reach: string }[] }, version: string, installed: string, desired: string): string {
  const counts = listing.hosts.map(host => {
    const panes = listing.panes.filter(p => p.host === host.name && p.state !== 'exited' && !['codex', 'claude', 'grok', 'shell'].includes(p.kind ?? ''));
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

export function updateSummary(rows: readonly UpdateResultRow[]): string {
  const seats = new Map<string, UpdateResultRow>();
  for (const row of rows) if (row.seat && !row.tab.endsWith(':*') && !['codex', 'claude', 'grok', 'shell'].includes(row.runtime ?? '')) {
    const key = `${row.tab.split(':')[0]}:${row.seat}`;
    const prior = seats.get(key);
    const rank = { skipped: 0, updated: 1, waiting: 2, failed: 3 } as const;
    if (!prior || rank[row.result] > rank[prior.result]) seats.set(key, row);
  }
  const values = [...seats.entries()];
  const migrated = values.filter(([, row]) => row.result === 'updated').length;
  const waiting = values.filter(([, row]) => row.result === 'waiting');
  const failed = values.filter(([, row]) => row.result === 'failed');
  const failedHosts = rows.filter(row => row.tab.endsWith(':*') && row.result === 'failed').map(row => safe(row.tab));
  const others = rows.filter(row => ['codex', 'claude', 'grok', 'shell'].includes(row.runtime ?? '') && !row.tab.endsWith(':*')).length;
  const eln = rows.filter(row => !row.tab.endsWith(':*') && row.seat && !['codex', 'claude', 'grok', 'shell'].includes(row.runtime ?? ''));
  const tabCount = (result: UpdateResultRow['result']) => eln.filter(row => row.result === result).length;
  const unidentified = rows.filter(row => !row.tab.endsWith(':*') && !row.seat && row.detail.startsWith('unidentified tab')).map(row => safe(row.tab));
  return `Done: migrated ${migrated} · waiting ${waiting.length}${waiting.length ? ` (${waiting.map(([name, row]) => `${safe(name)}: ${safe(row.detail)}`).join(', ')})` : ''} · unreachable ${failed.length}${failed.length ? ` (${failed.map(([name]) => safe(name)).join(', ')})` : ''}${failedHosts.length ? ` · unreachable hosts ${failedHosts.length} (${failedHosts.join(', ')})` : ''}\neln tabs: migrated ${tabCount('updated')} / waiting ${tabCount('waiting')} / unreachable ${tabCount('failed')} · other runtimes: ${others} (no migration needed)${unidentified.length ? `\nunidentified eln tabs: ${unidentified.length} (${unidentified.join(', ')}) — no seat identity, not migrated` : ''}`;
}

/** REMOTE-UPDATE-TRANSPORT ④ (11-30): a remote host whose update failed is an incident owned by the guardian (kit/incident ·
 *  one key per host · idempotent) — not only an rc 1 line in a rail log. A host that updated this run resolves its key. */
export const remoteUpdateIncidentKey = (host: string): string => `els-update-all-remote:${host}`;
export function remoteUpdateIncidents(rows: readonly UpdateResultRow[]): { raise: { host: string; detail: string }[]; resolve: string[] } {
  const raise: { host: string; detail: string }[] = []; const resolve: string[] = [];
  for (const row of rows) {
    if (!row.tab.endsWith(':*')) continue;
    const host = row.tab.slice(0, -2);
    if (!host || host === HERDR_HOST_NAME) continue;
    if (row.result === 'failed') {
      const panes = rows.filter(r => r.tab.startsWith(`${host}:`) && !r.tab.endsWith(':*') && r.result === 'failed').length;
      raise.push({ host, detail: `els update-all: remote host ${host} not updated — ${row.detail} · ${panes} tab(s) left on their old build` });
    } else if (row.result === 'updated') resolve.push(host);
  }
  return { raise, resolve };
}

/** A request returning "waiting" only means the running TUI accepted the turn-boundary wait. */
export async function updateAllElsTabs(deps: UpdateAllDeps): Promise<{ ok: boolean; rows: UpdateResultRow[]; reason?: string; requested?: number }> {
  const sender = deps.sender();
  if (sender !== 'OP' && sender !== 'RES-INFRA') return { ok: false, rows: [], reason: 'operator-seat-required' };
  const approved = deps.expectedDesired;
  if (approved !== undefined && (!SHA.test(approved) || deps.target().desired?.toLowerCase() !== approved.toLowerCase()))
    return { ok: false, rows: [], reason: 'approved-desired-changed' };
  await deps.prepare?.();
  const { desired, installed } = deps.target();
  if (approved !== undefined && desired?.toLowerCase() !== approved.toLowerCase())
    return { ok: false, rows: [], reason: 'approved-desired-changed' };
  if (!desired || !installed || !SHA.test(desired) || !SHA.test(installed) || desired.toLowerCase() !== installed.toLowerCase())
    return { ok: false, rows: [], reason: 'desired-build-not-installed' };
  const listing = await deps.list();
  if (!Array.isArray(listing.panes) || !Array.isArray(listing.hosts)) return { ok: false, rows: [], reason: 'invalid-els-list' };
  if (!deps.localOnly && (listing.hostsProblem || listing.rejectedHosts?.length)) return { ok: false, rows: [], reason: 'els-host-registry-invalid' };
  if (!listing.hosts.some(host => host.reach === 'local')) return { ok: false, rows: [], reason: 'local-els-owner-unavailable' };
  const seats = deps.seats(); // A failed ledger read must throw; an empty result is only a confirmed empty ledger.
  const rows: UpdateResultRow[] = [];
  const verifiedElnRows = new Set<number>();
  let requested = 0; let requestedKnown = true;
  const pending = new Map<string, { oldPid: number; oldStartedAt?: number; oldBuild: string; sessionId: string; cwd: string; rowIndexes: number[] }>();
  const seen = new Map<string, { expected: SeatControlExpected; request: { status: string; reason?: string } }>();
  for (const pane of listing.panes) {
    if (!pane || typeof pane.address !== 'string' || typeof pane.host !== 'string' || typeof pane.reach !== 'string' || typeof pane.state !== 'string' || typeof pane.cwd !== 'string')
      return { ok: false, rows: [], reason: 'invalid-els-pane' };
    if (!listing.hosts.some(host => host.name === pane.host)) return { ok: false, rows: [], reason: 'unregistered-els-pane-host' };
  }
  for (const host of listing.hosts) {
    if (!host || typeof host.name !== 'string' || typeof host.reach !== 'string') return { ok: false, rows: [], reason: 'invalid-els-host' };
    if (host.reach === 'local' || deps.localOnly) continue;
    const remotePanes = listing.panes.filter(pane => pane.host === host.name);
    // REMOTE-UPDATE-TRANSPORT (11-30): `herdr` is this Mac's herdr panes shown as one more host, not a registered SSH host —
    // its panes are not ELS tabs and nothing here can migrate them. Listed as skipped, never a failed remote update.
    if (host.name === HERDR_HOST_NAME) {
      for (const pane of remotePanes) rows.push({ tab: pane.address, seat: pane.seat ?? '', result: 'skipped', detail: 'herdr pane on this Mac — not an ELS tab' });
      continue;
    }
    if (host.reach !== 'up' || !deps.remoteUpdate) {
      rows.push({ tab: `${host.name}:*`, seat: '', result: 'failed', detail: host.reach !== 'up' ? 'remote host unavailable' : 'remote update not configured' });
      for (const pane of remotePanes) rows.push({ tab: pane.address, seat: pane.seat ?? '', result: 'failed', detail: 'remote result unavailable' });
      continue;
    }
    const remoteDeadline = deps.now() + 31 * 60 * 1000;
    const remoteSeats = new Set(remotePanes.filter(pane => pane.seat && pane.state !== 'exited').map(pane => pane.seat));
    deps.progress?.(`Remote update requested: ${safe(host.name)} · ${remoteSeats.size} seats awaiting confirmation`);
    const stop = deps.progress ? (deps.every ?? ((callback, ms) => {
      const timer = setInterval(callback, ms); return () => clearInterval(timer);
    }))(() => deps.progress?.(`Remote ${safe(host.name)} · ${remoteSeats.size} seats awaiting confirmation · ${Math.ceil(Math.max(0, remoteDeadline - deps.now()) / 1000)}s remaining`), 30_000) : () => {};
    try {
      const outcome = await deps.remoteUpdate(host, remotePanes, desired);
      if (Number.isSafeInteger(outcome.requested) && outcome.requested! >= 0) requested += outcome.requested!;
      else requestedKnown = false;
      const expected = new Set(remotePanes.map(pane => pane.address));
      if (outcome.panes.length !== expected.size || outcome.panes.some(row => !expected.delete(row.tab)) || expected.size) throw new Error('remote result does not match listed panes');
      rows.push({ tab: `${host.name}:*`, seat: '', result: outcome.result, detail: outcome.detail }, ...outcome.panes);
    } catch (error) {
      requestedKnown = false;
      rows.push({ tab: `${host.name}:*`, seat: '', result: 'failed', detail: `remote update failed: ${error instanceof Error ? error.message : String(error)}` });
      for (const pane of remotePanes) rows.push({ tab: pane.address, seat: pane.seat ?? '', result: 'failed', detail: 'remote result unavailable' });
    } finally { stop(); }
  }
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
    while (parent !== undefined && parent > 1 && !seen.has(parent)) {
      if (parent === panePid) return true;
      seen.add(parent);
      parent = tree.get(parent);
    }
    return false;
  };
  // SEAT-IDENTITY-WITHOUT-SEAT-STATE ⓒ (11-30 HAND-03·04·11·13·16): a live TUI in this pane whose row carries no seat (it booted
  // when identity still needed the seat-state folder) is named by its own folder (identity door · env-free).
  const liveRowsOf = (pane: UpdatePane) => Number.isSafeInteger(pane.pid) && pane.pid! > 0
    ? seats.filter(row => row.kind === 'tui' && row.alive && row.workdir === pane.cwd && paneCoversOwner(row.ownerPid, pane.pid!)) : [];
  const requestPane = async (pane: UpdatePane): Promise<void> => {
    let seat = pane.seat ?? '';
    const index = rows.length;
    if (pane.reach !== 'local') return;
    if (pane.state === 'exited') { rows.push({ tab: pane.address, seat, result: 'skipped', detail: 'exited' }); return; }
    if (['codex', 'claude', 'grok', 'shell'].includes(pane.kind ?? '')) { rows.push({ tab: pane.address, seat, runtime: pane.kind, result: 'skipped', detail: `${pane.kind} tab, uses new install on next command` }); return; }
    // UPDATE-ALL-NON-ELN-RUNTIME (12-01 01:49 · HAND-AGY-1·2·3): a tab running another runtime (agy · kind other) with no live eln
    // TUI behind it has nothing to migrate — skipped, never «live TUI missing».
    if (pane.kind && !['eln', 'pty'].includes(pane.kind) && liveRowsOf(pane).length === 0
      && !seats.some(row => row.kind === 'tui' && row.alive && !!seat && row.seat === seat && row.workdir === pane.cwd)) {
      rows.push({ tab: pane.address, seat, runtime: pane.kind, result: 'skipped', detail: `runtime ${safe(pane.kind)} — not an eln TUI` }); return;
    }
    if (!seat) {
      const live = liveRowsOf(pane);
      const named = [...new Set(live.map(row => row.seat || seatOfFolder(row.workdir ?? '') || ''))];
      seat = named.length === 1 ? named[0]! : '';
      // An eln TUI not on the desired build that no fact names is listed (row + summary line), never skipped silently — but it is
      // not a failed update (12-01 01:49: 14 such tabs turned a good rail into rc 1). It needs a restart by hand; the rc stays 0.
      if (!seat && (live.length > 0 || pane.kind === 'eln') && pane.build?.age !== 'current') {
        rows.push({ tab: pane.address, seat: '', result: 'skipped', detail: `unidentified tab — eln TUI with no seat identity on build ${(pane.build?.sha ?? 'unknown').slice(0, 12)} (desired ${desired.slice(0, 12)})` }); return;
      }
      if (!seat) { rows.push({ tab: pane.address, seat, result: 'skipped', detail: 'not a seat tab' }); return; }
    }
    if (!SEAT.test(seat)) { rows.push({ tab: pane.address, seat, result: 'failed', detail: 'invalid seat identity' }); return; }
    if (!Number.isSafeInteger(pane.pid) || pane.pid! <= 0) { rows.push({ tab: pane.address, seat, result: 'failed', detail: 'pane process identity unavailable' }); return; }
    if (!authorizeSeatControl({ sender, target: seat, sameHost: true })) { rows.push({ tab: pane.address, seat, result: 'failed', detail: 'seat control denied' }); return; }
    let matches = seats.filter(row => row.kind === 'tui' && row.alive && row.seat === seat && row.workdir === pane.cwd && paneCoversOwner(row.ownerPid, pane.pid!));
    if (matches.length === 0) {
      const seatless = liveRowsOf(pane).filter(row => !row.seat && seatOfFolder(row.workdir ?? '') === seat);
      if (seatless.length === 1) {
        if (!deps.stampSeat?.(seatless[0]!.id, seat)) { rows.push({ tab: pane.address, seat, result: 'failed', detail: `seat not registered on its TUI row (${seatless[0]!.id}) — restart ${seat}` }); return; }
        deps.progress?.(`Seat registered: ${safe(seat)} · ${safe(seatless[0]!.id)} (booted without a seat identity)`);
        matches = [{ ...seatless[0]!, seat }];
      }
    }
    if (matches.length !== 1) { rows.push({ tab: pane.address, seat, result: 'failed', detail: matches.length ? 'ambiguous seat' : 'live TUI missing' }); return; }
    verifiedElnRows.add(index);
    const old = matches[0]!;
    if (!old.sessionId) { rows.push({ tab: pane.address, seat, result: 'failed', detail: 'session identity unavailable' }); return; }
    // UPDATE-ALL-SKIP-CURRENT (11-26 · hands rebooted twice per rail): a TUI that already runs the desired install is not
    // migrated again. A second update-all wave (2–3 min after the first) re-sent migrate to panes that had just relaunched
    // on the new build, so each hand rebooted a second time (`tui.self-restart relaunch staleReason: same-as-installed`,
    // 14 of 34 relaunches on 11-26 21:30–23:58) and lost its turn context and queue for nothing.
    if (old.build?.source === 'installed' && old.build.sha.toLowerCase() === desired.toLowerCase()) {
      rows.push({ tab: pane.address, seat, result: 'updated', detail: desired.slice(0, 12) }); return;
    }
    const expected = { id: old.id, ownerPid: old.ownerPid, sessionId: old.sessionId, workdir: pane.cwd };
    const prior = seen.get(seat);
    if (prior && (prior.expected.id !== expected.id || prior.expected.ownerPid !== expected.ownerPid
      || prior.expected.sessionId !== expected.sessionId || prior.expected.workdir !== expected.workdir)) {
      rows.push({ tab: pane.address, seat, result: 'failed', detail: 'ambiguous seat target' }); return;
    }
    deps.progress?.(`Migration requested: ${safe(pane.address)} · ${safe(seat)}`);
    let request = prior?.request;
    if (!request) {
      // OP P0 #133752 ② — desired 는 실행 중 고정: 새 이전 발행 시점에 desired/설치본이 바뀌어 있으면 낡은 빌드로 더 이상 이전하지 않는다.
      const current = deps.target();
      if (current.desired?.toLowerCase() !== desired.toLowerCase() || current.installed?.toLowerCase() !== installed.toLowerCase()) {
        rows.push({ tab: pane.address, seat, result: 'failed', detail: 'desired-build-changed' });
        return;
      }
      requested++;
      try { request = await deps.migrate(seat, expected); }
      catch (error) { request = { status: 'failed', reason: error instanceof Error ? error.message : String(error) }; }
      seen.set(seat, { expected, request });
    }
    if (request.status !== 'success' || (request.reason !== 'waiting' && request.reason !== 'accepted')) {
      rows.push({ tab: pane.address, seat, result: 'failed', detail: request.reason ?? request.status }); return;
    }
    rows.push({ tab: pane.address, seat, result: 'waiting', detail: 'turn boundary or restart pending' });
    const item = pending.get(seat);
    if (item) item.rowIndexes.push(index);
    else pending.set(seat, { oldPid: old.ownerPid, oldStartedAt: old.startedAt, oldBuild: old.build?.sha ?? 'unknown', sessionId: old.sessionId, cwd: pane.cwd, rowIndexes: [index] });
  };
  // OP and its acting seat are never down together: OP waits until the acting seat's own migration is verified.
  const deferredOp: UpdatePane[] = [];
  for (const pane of listing.panes) {
    if (deps.baton && pane.seat === 'OP' && pane.reach === 'local' && pane.state !== 'exited'
      && !['codex', 'claude', 'grok', 'shell'].includes(pane.kind ?? '')) { deferredOp.push(pane); continue; }
    const before = rows.length;
    await requestPane(pane);
    for (const row of rows.slice(before)) if (row.result === 'failed' || row.result === 'skipped')
      deps.progress?.(`Seat ${row.result === 'failed' ? 'fail' : 'skipped'}: ${safe(row.seat || '-')} · ${safe(row.tab)} (${safe(row.detail)})`);
  }
  const skipOp = async (why: string): Promise<void> => {
    for (const pane of deferredOp.splice(0)) rows.push({ tab: pane.address, seat: 'OP', result: 'waiting', detail: `OP not restarted this wave: ${why}` });
    try { await deps.baton?.skip(why); } catch { /* the skip row is the record */ }
  };
  const timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const patienceAt = deps.now() + Math.min(BATON_PATIENCE_MS, Math.floor(timeoutMs / 3));
  const startOp = async (current: readonly UpdateSeatRow[]): Promise<void> => {
    const baton = deps.baton!;
    const candidates = [baton.acting, ...(baton.fallbacks ?? []).filter(seat => seat !== baton.acting && seat !== 'OP')];
    // Healthy = not restarting, no failed/waiting row, and a live eln TUI row (or a live codex/claude/grok local pane).
    const healthy = (seat: string): boolean => !pending.has(seat)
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
    const oldPids = current.filter(row => row.kind === 'tui' && row.seat === 'OP').map(row => row.ownerPid);
    let handed: { ok: boolean; reason?: string };
    try { handed = await baton.hand(`update-all migration to ${desired.slice(0, 12)}`, oldPids, chosen); }
    catch (error) { handed = { ok: false, reason: error instanceof Error ? error.message : String(error) }; }
    if (!handed.ok) { await skipOp(`acting-unhealthy (hand refused: ${safe(handed.reason ?? 'unknown')})`); return; }
    deps.progress?.(`OP lease handed to ${safe(chosen)}${chosen === baton.acting ? '' : ` (fallback: ${safe(baton.acting)} ${pending.has(baton.acting) ? 'still restarting' : 'unhealthy'})`} · migrating OP`);
    for (const pane of deferredOp.splice(0)) await requestPane(pane);
    if (!pending.has('OP')) { try { await baton.giveBack('OP migration was not started'); } catch { /* lease expires on its own */ } }
  };
  const deadline = deps.now() + timeoutMs;
  // OP alone may run past the deadline (bounded) while its baton or its own restart is unresolved.
  const opDeadline = deadline + Math.min(BATON_EXTRA_MS, Math.floor(timeoutMs * 2 / 3));
  const opUnresolved = (): boolean => !!deps.baton && (deferredOp.length > 0 || pending.has('OP'));
  let extendedNoted = false;
  let nextProgress = deps.now() + 30_000;
  while ((pending.size || deferredOp.length) && (deps.now() < deadline || (opUnresolved() && deps.now() < opDeadline))) {
    if (!extendedNoted && deps.now() >= deadline) {
      extendedNoted = true;
      deps.progress?.(`Deadline reached; OP keeps waiting up to ${Math.ceil((opDeadline - deps.now()) / 1000)}s more for its baton`);
    }
    let current: readonly UpdateSeatRow[];
    try { await deps.sleep(1_000); current = deps.seats(); }
    catch (error) {
      const detail = `verification failed: ${error instanceof Error ? error.message : String(error)}`;
      for (const wait of pending.values()) for (const index of wait.rowIndexes)
        rows[index] = { ...rows[index]!, result: 'failed', detail };
      pending.clear();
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
      if (!restarted || next.sessionId !== wait.sessionId || next.build?.source !== 'installed'
        || next.build.sha.toLowerCase() !== desired.toLowerCase()) continue;
      let detail = desired.slice(0, 12);
      if (seat === 'OP' && deps.baton) {
        let back = false;
        try { back = await deps.baton.giveBack(`update-all: new OP ${next.ownerPid} on ${desired.slice(0, 12)}`); } catch { back = false; }
        detail += back ? ' · baton returned' : ' · baton return pending';
      }
      for (const index of wait.rowIndexes) rows[index] = { ...rows[index]!, result: 'updated', detail };
      deps.progress?.(`Seat done: ${safe(seat)} · ${safe(wait.oldBuild.slice(0, 12))}→${desired.slice(0, 12)}`);
      pending.delete(seat);
    }
    if (deferredOp.length) await startOp(current);
    const now = deps.now();
    if (pending.size && now >= nextProgress) {
      deps.progress?.(`Remaining seats: ${pending.size} · ${Math.ceil(Math.max(0, deadline - now) / 1000)}s remaining`);
      nextProgress = now + 30_000;
    }
  }
  if (pending.size) deps.progress?.(`Stragglers at deadline: ${[...pending].map(([seat, wait]) => `${safe(seat)} (still ${safe(wait.oldBuild.slice(0, 12))})`).join(', ')}`);
  for (const wait of pending.values()) for (const index of wait.rowIndexes)
    rows[index] = { ...rows[index]!, result: 'waiting', detail: 'deadline; turn or restart unverified' };
  if (deferredOp.length) await skipOp('acting-unhealthy (deadline before the acting seat was verified)');
  for (let index = 0; index < rows.length; index++) {
    const pane = listing.panes.find(p => p.address === rows[index]!.tab);
    if (pane && !rows[index]!.runtime) rows[index] = { ...rows[index]!, runtime: verifiedElnRows.has(index) ? 'eln' : pane.kind === 'pty' ? 'unknown' : pane.kind };
  }
  const finalTarget = deps.target();
  const targetChanged = finalTarget.desired?.toLowerCase() !== desired.toLowerCase() || finalTarget.installed?.toLowerCase() !== installed.toLowerCase();
  if (targetChanged) {
    for (let index = 0; index < rows.length; index++) if (rows[index]!.result === 'updated')
      rows[index] = { ...rows[index]!, result: 'failed', detail: 'desired or installed build changed during migration' };
  }
  return { ok: !targetChanged && (rows.some(row => row.result === 'updated') || (!!deps.localOnly && rows.every(row => row.result === 'skipped')))
    // A straggler still waiting at the deadline is listed, not a failure; only a failed seat makes the run fail.
    && rows.every(row => row.result !== 'failed')
    && rows.every(row => !row.tab.endsWith(':*') || row.result === 'updated'), rows, ...(requestedKnown ? { requested } : {}),
    ...(targetChanged ? { reason: 'desired-build-changed' } : rows.length === 0 ? { reason: 'no-tabs' } : {}) };
}
