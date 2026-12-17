// ELS-WORKER-LEDGER-LIVE (WORKER-UNIFY-V2 first slice · §6-3 stage 1 close-out · 대표 12-02 «TA 와 워커 통합도 작업을 시작»).
//
// S: the one worker registry (src/nexus/worker-registry · #41175) and the els report path (els-report.ts · core.ts
//    reportWorkerSpawnSafe/reportWorkerStateSafe) are on main, and nexus serves the registry file.
// C: the production els server never passed a reporter. Measured 12-02 15:1x KST on the HQ registry file: 2769 `registered`
//    events, every one a loop scale-out lease (`scale:*`), and 0 els panes. So every reader of the registry (supervisors ·
//    tab badges · ELS-ORCH · SUPERVISE-VIA-WORKER-REGISTRY) sees no hand tab, seat or agent pane.
// Q: what is the smallest step that makes the registry hold the live panes without slowing els down?
// A: this module. It is the store reporter plus three things the production path needs:
//    ① dedupe: a repeated state is written again only after same_state_rewrite_minutes (a liveness mark for the stall
//       reading · not one write per frame).
//    ② reconcile on server start: a pane already in the journal (adopted holder) is registered, and a `worker-*` row whose
//       pane left the journal while els was down is marked done.
//    ③ terminal sweep (graphs/policies/els-worker-ledger.yaml): a done/failed row whose pane left the journal leaves the
//       registry after terminal_keep_minutes, with one `stopped` event. It runs on pane spawn and server start only, never on a timer.
//
// 세 얼굴: 관측 = the registry rows/watch events (one `registered` per pane · `state` only on change) / 판단 근거 = the policy
//   YAML (terminal_keep_minutes) / 수복과 인계 = a failed write never blocks a pane (core's *Safe wrappers) and is written to
//   stderr once per pane and op.
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { reportWorkerSpawned, type ElsPaneSpawnReport, type ElsStateChangeReport, type ElsWorkerRegistryReporter } from '../nexus/worker-registry/els-report.js';
import type { WorkerRegistryStore } from '../nexus/worker-registry/store.js';
import type { WorkerKind } from '../nexus/worker-registry/types.js';
import { isWorkerState, type WorkerState } from '../worker/contract.js';
import type { SpaceJournal } from './space.js';

export interface ElsWorkerLedgerPolicy {
  readonly terminalKeepMinutes: number;
  readonly terminalKeepMs: number;
  readonly sameStateRewriteMinutes: number;
  readonly sameStateRewriteMs: number;
  /** contention wait for one registry write (nexus · scale-out share the file) — short, so a busy file never stalls els */
  readonly busyTimeoutMs: number;
  /** ELS-LS-HQ-CACHE-1: an offline remote-host probe is not issued again until this window ends. */
  readonly hostProbeTtlMs?: number;
}

/** Fallback only when graphs/policies/els-worker-ledger.yaml is missing or a value is invalid — the YAML is the source. */
const fallbackLedgerPolicy = { terminalKeepMinutes: 60, sameStateRewriteMinutes: 5, busyTimeoutMs: 250, hostProbeTtlMs: 60_000 };
const MINUTE = 60_000; // not-policy: unit conversion

export const elsWorkerLedgerPolicyPath = (repoRoot = resolve(import.meta.dir, '../..')): string =>
  join(repoRoot, 'graphs', 'policies', 'els-worker-ledger.yaml');

const minutesOf = (v: unknown, fallback: number): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : fallback);

/** Parse graphs/policies/els-worker-ledger.yaml; a missing or invalid value falls back to fallbackLedgerPolicy. */
export function loadElsWorkerLedgerPolicy(path = elsWorkerLedgerPolicyPath()): ElsWorkerLedgerPolicy {
  let raw: { terminal_keep_minutes?: unknown; same_state_rewrite_minutes?: unknown; busy_timeout_ms?: unknown; host_probe_ttl_ms?: unknown } = {};
  try {
    if (existsSync(path)) {
      const v = parseYaml(readFileSync(path, 'utf8')) as unknown;
      if (v && typeof v === 'object') raw = v as typeof raw;
    }
  } catch { /* the code defaults stand */ }
  const keep = minutesOf(raw.terminal_keep_minutes, fallbackLedgerPolicy.terminalKeepMinutes);
  const rewrite = minutesOf(raw.same_state_rewrite_minutes, fallbackLedgerPolicy.sameStateRewriteMinutes);
  const busy = minutesOf(raw.busy_timeout_ms, fallbackLedgerPolicy.busyTimeoutMs);
  const probeTtl = minutesOf(raw.host_probe_ttl_ms, fallbackLedgerPolicy.hostProbeTtlMs);
  return { terminalKeepMinutes: keep, terminalKeepMs: Math.round(keep * MINUTE), sameStateRewriteMinutes: rewrite, sameStateRewriteMs: Math.round(rewrite * MINUTE), busyTimeoutMs: Math.round(busy), hostProbeTtlMs: Math.round(probeTtl) };
}

/** One remote-host probe answer. `offline` is the only result the cache holds for the whole TTL. */
export interface HostProbeAnswer { readonly offline: boolean }

/**
 * ELS-LS-HQ-CACHE-1: a host that just probed offline is not probed again until `ttlMs` passes.
 * A host that answered is not cached here — the next read probes it again.
 * An in-flight probe is shared, so two readers in the same window issue one ssh.
 * The TTL runs from the moment the offline answer completes, not from when the probe started:
 * a slow offline probe still holds the host for the full window after it answers.
 */
export function cachedOfflineHostProbe(
  probe: (host: string) => Promise<HostProbeAnswer>,
  ttlMs: number,
  now: () => number = Date.now,
): (host: string) => Promise<HostProbeAnswer> {
  const seen = new Map<string, { at: number | null; answer: Promise<HostProbeAnswer> }>();
  return (host) => {
    const hit = seen.get(host);
    if (hit && (hit.at === null || now() - hit.at < ttlMs)) return hit.answer;
    const entry: { at: number | null; answer: Promise<HostProbeAnswer> } = { at: null, answer: Promise.resolve({ offline: true }) };
    entry.answer = probe(host).then(
      (value) => {
        if (value.offline) entry.at = now();
        else if (seen.get(host) === entry) seen.delete(host);
        return value;
      },
      (error: unknown) => { entry.at = now(); throw error; },
    );
    seen.set(host, entry);
    return entry.answer;
  };
}

/** Seconds ssh waits for a remote host before the probe calls it offline. */
const SSH_PROBE_CONNECT_TIMEOUT_S = 5; // not-policy: transport bound, same order as els eln-attach ssh
/** Hard stop for one probe process (connect timeout ⊕ margin). */
const SSH_PROBE_KILL_MS = 8_000; // not-policy: transport bound

/** The real remote-host boundary `els serve` uses: the person's ssh in BatchMode runs `true` on the host. */
export async function sshHostProbe(host: string): Promise<HostProbeAnswer> {
  if (!host || host.startsWith('-')) return { offline: true };
  const child = Bun.spawn(['ssh', '-o', 'BatchMode=yes', '-o', `ConnectTimeout=${SSH_PROBE_CONNECT_TIMEOUT_S}`, host, 'true'], { stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' });
  const timer = setTimeout(() => { try { child.kill(); } catch { /* already gone */ } }, SSH_PROBE_KILL_MS);
  try { return { offline: (await child.exited) !== 0 }; } finally { clearTimeout(timer); }
}

/**
 * `els serve`'s reporter: the live reporter with the remote-host probe wired in (default {@link sshHostProbe}),
 * so every reconcile on this one instance shares the offline-host cache.
 */
export function createServeElsWorkerReporter(
  store: WorkerRegistryStore,
  opts: Omit<LiveElsWorkerReporterOpts, 'probeHost'> & { readonly probeHost?: (host: string) => Promise<HostProbeAnswer> },
): LiveElsWorkerReporter<Promise<ReconcileResult>> {
  return createLiveElsWorkerReporter(store, { ...opts, probeHost: opts.probeHost ?? sshHostProbe });
}

/** The worker row id els owns for a pane — the same id `reportWorkerSpawned` writes. */
export const paneWorkerId = (paneId: string): string => `worker-${paneId}`;
const ELS_ROW_PREFIX = 'worker-';
const TERMINAL: readonly WorkerState[] = ['done', 'failed'];

/** One pty pane as the registry sees it (journal pane ⊕ its workspace). */
export interface LivePaneFact {
  readonly paneId: string;
  readonly kind: WorkerKind;
  readonly title: string;
  readonly host: string | null;
  readonly owner: string | null;
  readonly parentPane: string | null;
  /** journal pane state (working · idle · blocked · done · exited) */
  readonly paneState: string;
}

/** Journal → the pty panes the registry should hold (the same kind/host/owner words core's spawn report uses). */
export function livePaneFacts(journal: SpaceJournal): LivePaneFact[] {
  const wsById = new Map(journal.workspaces.map((ws) => [ws.id, ws] as const));
  const wsOfTab = new Map(journal.tabs.map((tab) => [tab.id, wsById.get(tab.workspaceId)] as const));
  return journal.panes.filter((pane) => pane.kind === 'pty').map((pane) => {
    const ws = wsOfTab.get(pane.tabId);
    return {
      paneId: pane.id,
      kind: pane.place?.runtime === 'pod' ? 'cli' : 'pane-agent',
      title: pane.title,
      host: ws?.host && ws.host !== 'local' ? ws.host : null,
      owner: pane.ownerSeat ?? pane.seatIdentity ?? null,
      parentPane: pane.parentPane ?? null,
      paneState: pane.state,
    };
  });
}

/** Journal pane state → contract state at server start (blocked = waiting for a person · exited = ended). */
export function contractStateOfPane(paneState: string): WorkerState {
  switch (paneState) {
    case 'idle': return 'idle';
    case 'blocked': return 'needs-approval';
    case 'done':
    case 'exited': return 'done';
    default: return 'working';
  }
}

export interface ReconcileResult {
  readonly registered: number;
  readonly closed: number;
  readonly swept: number;
  /** panes the registry refused to register (stderr names the count) */
  readonly refused: number;
}

export interface LiveElsWorkerReporter<Result extends ReconcileResult | Promise<ReconcileResult> = ReconcileResult | Promise<ReconcileResult>> extends ElsWorkerRegistryReporter {
  /** Server start: register journal panes the registry lacks · mark rows of vanished panes done · sweep. */
  reconcile(panes: readonly LivePaneFact[]): Result;
  /** Remove done/failed `worker-*` rows whose pane left the journal at least terminal_keep_minutes ago. */
  sweepTerminal(): number;
}

export interface LiveElsWorkerReporterOpts {
  readonly policy?: ElsWorkerLedgerPolicy;
  readonly now?: () => number;
  /**
   * One remote-host reachability read. Absent = no probe (local panes register as before).
   * An offline answer is cached for host_probe_ttl_ms; a live answer is not.
   */
  readonly probeHost?: (host: string) => Promise<HostProbeAnswer>;
  /** Pane ids now in the els journal (live and exited-but-kept) — rows of these panes are never swept. */
  readonly journalPaneIds: () => ReadonlySet<string>;
}

// Startup reads the counts synchronously unless a remote probe was supplied.
export function createLiveElsWorkerReporter(
  store: WorkerRegistryStore, opts: LiveElsWorkerReporterOpts & { readonly probeHost?: undefined },
): LiveElsWorkerReporter<ReconcileResult>;
export function createLiveElsWorkerReporter(
  store: WorkerRegistryStore, opts: LiveElsWorkerReporterOpts & { readonly probeHost: NonNullable<LiveElsWorkerReporterOpts['probeHost']> },
): LiveElsWorkerReporter<Promise<ReconcileResult>>;
export function createLiveElsWorkerReporter(store: WorkerRegistryStore, opts: LiveElsWorkerReporterOpts): LiveElsWorkerReporter;
export function createLiveElsWorkerReporter(store: WorkerRegistryStore, opts: LiveElsWorkerReporterOpts): LiveElsWorkerReporter {
  const policy = opts.policy ?? loadElsWorkerLedgerPolicy();
  const now = opts.now ?? (() => Date.now());
  const probeHost = opts.probeHost ? cachedOfflineHostProbe(opts.probeHost, policy.hostProbeTtlMs ?? fallbackLedgerPolicy.hostProbeTtlMs, now) : null;
  /** last state written per pane — a repeated state is written again only after same_state_rewrite_minutes (liveness). */
  const lastState = new Map<string, { readonly state: WorkerState; readonly atMs: number }>();

  const register = (report: ElsPaneSpawnReport): string => {
    const id = paneWorkerId(report.paneId);
    const row = store.getWorker(id);
    if (row) { lastState.set(report.paneId, { state: row.actualState, atMs: Date.parse(row.updatedAt) || now() }); return id; }
    // the parent link is written only when the parent pane is itself in the registry (orphan detection reads it)
    const parent = report.parentPane ? store.getWorker(paneWorkerId(report.parentPane)) : undefined;
    reportWorkerSpawned(store, { ...report, ...(parent ? { parent: parent.id } : {}) });
    lastState.set(report.paneId, { state: 'working', atMs: now() });
    return id;
  };

  const setState = (paneId: string, eventId: string | null, state: WorkerState): string | null => {
    const last = lastState.get(paneId);
    if (last && last.state === state && now() - last.atMs < policy.sameStateRewriteMs) return paneWorkerId(paneId);
    const id = store.applyLegacyPaneState(paneId, eventId, state);
    if (id) lastState.set(paneId, { state, atMs: now() });
    return id;
  };

  const sweepTerminal = (): number => {
    const keep = opts.journalPaneIds();
    const t = now();
    let swept = 0;
    for (const row of store.listWorkers()) {
      if (!row.id.startsWith(ELS_ROW_PREFIX) || !row.paneId || keep.has(row.paneId)) continue;
      if (!TERMINAL.includes(row.actualState)) continue;
      const at = Date.parse(row.updatedAt);
      if (!Number.isFinite(at) || t - at < policy.terminalKeepMs) continue;
      if (store.deleteWorker(row.id)) { swept += 1; lastState.delete(row.paneId); }
    }
    return swept;
  };

  return {
    reportSpawn(report) {
      const id = register(report);
      sweepTerminal();
      return id;
    },
    reportState(report: ElsStateChangeReport) {
      if (!isWorkerState(report.state)) throw new Error(`bad worker state from els: ${report.state}`);
      return setState(report.paneId, report.eventId, report.state);
    },
    reconcile(panes) {
      if (!probeHost) return reconcileNow(panes, new Set());
      const hosts = [...new Set(panes.map((p) => p.host).filter((h): h is string => Boolean(h)))];
      return Promise.all(hosts.map(async (host) => {
        try { return (await probeHost(host)).offline ? host : null; } catch { return host; }
      })).then((down) => reconcileNow(panes, new Set(down.filter((h): h is string => h !== null))));
    },
    sweepTerminal,
  };

  function reconcileNow(panes: readonly LivePaneFact[], offline: ReadonlySet<string>): ReconcileResult {
      // SSH can outlive both a spawn and a close. Only current journal members may be registered or kept.
      const inJournal = probeHost ? opts.journalPaneIds() : new Set(panes.map((p) => p.paneId));
      let registered = 0;
      let closed = 0;
      let refused = 0;
      for (const p of panes) {
        if (!inJournal.has(p.paneId)) continue;
        // a remote host cached offline this window is not registered and is not probed again
        if (p.host && offline.has(p.host)) { refused += 1; continue; }
        // one pane the registry refuses (e.g. a host not in worker_hosts) never stops the others
        try {
          const before = store.getWorker(paneWorkerId(p.paneId));
          register({ paneId: p.paneId, eventId: null, kind: p.kind, goal: p.title, host: p.host, owner: p.owner, parentPane: p.parentPane });
          if (!before) registered += 1;
          const want = contractStateOfPane(p.paneState);
          // a row already done/failed keeps its outcome (core wrote failed on a non-zero exit)
          if (!before || (TERMINAL.includes(want) && !TERMINAL.includes(before.actualState))) setState(p.paneId, null, want);
        } catch { refused += 1; }
      }
      for (const row of store.listWorkers()) {
        if (!row.id.startsWith(ELS_ROW_PREFIX) || !row.paneId || inJournal.has(row.paneId)) continue;
        if (TERMINAL.includes(row.actualState)) continue;
        if (store.setActualState(row.id, 'done')) closed += 1;
      }
      return { registered, closed, swept: sweepTerminal(), refused };
  }
}

/** `els serve`: open the nexus worker registry file of this config dir · null (with one stderr line) when it cannot be opened. */
export async function openElsWorkerLedger(): Promise<WorkerRegistryStore | null> {
  try {
    const { WorkerRegistryStore } = await import('../nexus/worker-registry/store.js');
    const { nexusRootDir } = await import('../nexus/paths.js');
    const store = new WorkerRegistryStore(join(nexusRootDir(), 'worker-registry.sqlite'));
    store.db.exec(`PRAGMA busy_timeout = ${loadElsWorkerLedgerPolicy().busyTimeoutMs};`);
    return store;
  } catch (error) {
    process.stderr.write(`els worker-ledger: registry not opened — panes are not registry workers this run: ${error instanceof Error ? error.message : String(error)}\n`);
    return null;
  }
}
