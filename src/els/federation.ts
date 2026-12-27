import { drivePane, heldHand } from '../seat/seat-drive-lease.js';
import type { PopupTerminalRequest } from './popup-terminal.js';
// els federation (stage 2 + 5) — `els ls` and `els read` over this host's els server and the registered remote
// hosts, and the remote tab words (`do` · `new` · `close` · `attach`) when the address names another host. The local
// part is a request to the local owner (Unix socket); the remote part is HTTP on each host's window (`els serve
// --http`) — the owner THERE decides (its do-allow list, its audit) and owns the write. A host that does not answer
// stays in the list as down (`?`).

import { parsePaneSeatStatus, type PaneSeatStatus } from './seat-status.js';
import { formatAddress, parseAddress } from './address.js';
import type { ElsResult } from './core.js';
import type { FederatedHost, HostRegistry, HostRouteKind } from './hosts.js';
import { operatorFallbackRefusal } from './local-operator.js';
import type { ElsRequest } from './protocol.js';
import type { WorkerRegistryStore } from '../nexus/worker-registry/store.js';

export type HostReach = 'local' | 'up' | 'down';

export interface FederationDeps {
  readonly localHost: string;
  readonly askLocal: (request: ElsRequest) => Promise<ElsResult>;
  readonly registry: HostRegistry;
  /** GET `path` on `host`; rejects when the host cannot be reached in time. */
  readonly fetchJson: (host: FederatedHost, path: string) => Promise<{ status: number; body: unknown }>;
  /** POST `payload` to `path` on `host` (only `do` writes; the remote owner decides). */
  readonly postJson?: (host: FederatedHost, path: string, payload: unknown) => Promise<{ status: number; body: unknown }>;
  /** Remote-tab routes by kind (the seam: relay · vm plug in here). Absent `ssh` = the default built on postJson. */
  readonly routes?: Partial<Record<HostRouteKind, RemoteTabRoute>>;
  /** POST an envelope to the relay hub named by a `route: relay` host's baseUrl (ELS-REMOTE-TAB-RELAY). Present = the relay route is plugged. */
  readonly relayJson?: NonNullable<FederationDeps['postJson']>;
  /** ELS-REMOTE-TAB-1: a remote tab opened here registers as a registry worker (place.host = the remote host) and is marked done on close. Best-effort. */
  readonly workerMirror?: RemoteTabWorkerMirror;
}

export type RemoteTabWorkerMirror = Pick<WorkerRegistryStore, 'registerWorker' | 'setActualState' | 'getWorker'>;

/** Registry worker id of a remote tab: the federated address, so it is unique across hosts. */
export function remoteTabWorkerId(host: string, ws: string, tab: string, pane: string): string {
  return formatAddress({ host, ws, tab, pane });
}

/** Relay route: new and close travel as one envelope `{ op, target, payload }` to the relay hub (`<baseUrl>/els/relay`);
 *  the hub forwards it to the target host's owner, which decides. Attach is not carried (it needs a live stream). */
export function relayRoute(relayJson: NonNullable<FederationDeps['postJson']>): RemoteTabRoute {
  return {
    kind: 'relay',
    newPane: (host, payload) => relayJson(host, '/els/relay', { op: 'new', target: host.name, payload }),
    closePane: (host, payload) => relayJson(host, '/els/relay', { op: 'close', target: host.name, payload }),
  };
}

/** One way to reach a host's owner for the remote tab words. Each call is one request and one answer; the owner
 *  THERE decides (allow list, audit) and owns the pane. `new` answers the created-pane JSON; `close` takes the
 *  host's own `ws/tab/pane` or pane id. */
export interface DuplicateCloseGuard {
  readonly keep: string;
  readonly seat: string;
  readonly idleMs: number;
  readonly remoteKeep?: boolean;
}
export interface RemoteTabRoute {
  readonly kind: HostRouteKind;
  readonly newPane: (host: FederatedHost, payload: { ws: string; cwd: string; command: readonly string[]; title?: string; uniqueSeat?: string; from: string; cols?: number; rows?: number; showPopup?: boolean }) => Promise<{ status: number; body: unknown }>;
  readonly closePane: (host: FederatedHost, payload: { address: string; from: string; duplicate?: DuplicateCloseGuard }) => Promise<{ status: number; body: unknown }>;
}

/** Stage 1 route (`ssh` — direct tailnet reach): POST on the host's tailnet window. */
export function tailnetWindowRoute(postJson: NonNullable<FederationDeps['postJson']>): RemoteTabRoute {
  return {
    kind: 'ssh',
    newPane: (host, payload) => postJson(host, '/els/new', payload),
    closePane: (host, payload) => postJson(host, '/els/close', payload),
  };
}

export function hostRoute(host: FederatedHost): HostRouteKind {
  return host.route ?? 'ssh';
}

interface RemotePane { viewerCount?: number; personKeyAt?: number; pid?: number; inputHolder?: string; ws: string; tab: string; pane: string; title: string; cwd: string; state: string; model?: string; workspace?: string; size?: { cols: number; rows: number }; seat?: string | null; spaceCoordinator?: boolean; activityState?: string; kind?: string; build?: unknown; role?: 'coordinator';
  /** ELS-TAB-STATE-BADGE: decided once at the origin server; absent when that server is older (state then reads as before). */
  badge?: string; badgeLabel?: string; stalled?: boolean; lastEventAtMs?: number;
  /** SEAT-STATE-ENUM: the origin server's status codes, validated. */
  status?: PaneSeatStatus }

const reason = (error: unknown): string => error instanceof Error ? error.message : String(error);

/** The panes of a host's /els/ls answer, or undefined when the answer is malformed: no host name, or a pane whose
 *  `host:ws/tab/pane` address would not parse back to the same parts. */
function remotePanes(body: unknown, hostName: string): RemotePane[] | undefined {
  const record = body && typeof body === 'object' ? body as { host?: unknown; panes?: unknown } : undefined;
  if (!record || typeof record.host !== 'string' || record.host === '' || !Array.isArray(record.panes)) return undefined;
  const rows: RemotePane[] = [];
  for (const row of record.panes) {
    const pane = row && typeof row === 'object' ? row as Record<string, unknown> : undefined;
    if (!pane || !['ws', 'tab', 'pane'].every((key) => typeof pane[key] === 'string')) return undefined;
    const parts = { host: hostName, ws: pane.ws as string, tab: pane.tab as string, pane: pane.pane as string };
    const reparsed = parseAddress(formatAddress(parts));
    if (!reparsed || reparsed.ws !== parts.ws || reparsed.tab !== parts.tab || reparsed.pane !== parts.pane) return undefined;
    rows.push({ ws: parts.ws, tab: parts.tab, pane: parts.pane,
      title: String(pane.title ?? ''), cwd: String(pane.cwd ?? ''), state: String(pane.state ?? ''), build: pane.build,
      ...(typeof pane.viewerCount === 'number' && Number.isSafeInteger(pane.viewerCount) && pane.viewerCount >= 0 ? { viewerCount: pane.viewerCount } : {}),
      ...(typeof pane.personKeyAt === 'number' && Number.isSafeInteger(pane.personKeyAt) && pane.personKeyAt >= 0 ? { personKeyAt: pane.personKeyAt } : {}),
      ...(typeof pane.pid === 'number' && Number.isSafeInteger(pane.pid) && pane.pid > 1 ? { pid: pane.pid } : {}),
      ...(typeof pane.inputHolder === 'string' ? { inputHolder: pane.inputHolder } : {}),
      ...(typeof pane.model === 'string' ? { model: pane.model } : {}),
      ...(pane.size && typeof pane.size === 'object' && Number.isInteger((pane.size as { cols?: unknown }).cols) && Number.isInteger((pane.size as { rows?: unknown }).rows)
        ? { size: { cols: (pane.size as { cols: number }).cols, rows: (pane.size as { rows: number }).rows } } : {}),
      ...(typeof pane.workspace === 'string' && /^[A-Za-z0-9._-]{1,64}$/.test(pane.workspace) ? { workspace: pane.workspace } : {}),
      ...remoteSeatOf(pane),
      ...(pane.driveHolder === true ? { driveHolder: true } : {}),
      ...(typeof pane.kind === 'string' && ['eln', 'codex', 'claude', 'grok', 'shell', 'other'].includes(pane.kind) ? { kind: pane.kind } : {}),
      ...(pane.role === 'coordinator' ? { role: 'coordinator' } : {}),
      ...(pane.spaceCoordinator === true ? { spaceCoordinator: true } : {}),
      ...(typeof pane.activityState === 'string' && ['working', 'idle', 'blocked', 'exited', 'done', 'unknown'].includes(pane.activityState) ? { activityState: pane.activityState } : {}),
      ...(typeof pane.badge === 'string' ? { badge: pane.badge } : {}),
      ...(typeof pane.badgeLabel === 'string' ? { badgeLabel: pane.badgeLabel } : {}),
      ...(typeof pane.stalled === 'boolean' ? { stalled: pane.stalled } : {}),
      ...(parsePaneSeatStatus(pane.status) ? { status: parsePaneSeatStatus(pane.status) } : {}),
      ...(typeof pane.lastEventAtMs === 'number' && Number.isFinite(pane.lastEventAtMs) ? { lastEventAtMs: pane.lastEventAtMs } : {}) });
  }
  return rows;
}

const REMOTE_SEAT = /^[A-Z][A-Z0-9_-]{0,63}$/;
const AGENT_KINDS = new Set(['eln', 'codex', 'claude', 'grok']);

/**
 * REMOTE-HAND-HND-POOL (대표 11-30 09:4x «원격 탭도 … HND 풀 안으로»): the seat of a remote row. The origin's own seat wins; an
 * origin that lists none (an older server, or a hand opened through `zsh -lc '… exec eln'` — the remote hand door) gives the
 * seat of an agent pane whose cwd IS a seat folder (`…/seats/<SEAT>`, the same rule as the origin's cwd fallback and the hand
 * pool's paneSeatOf). Without it 14 remote hands read as «no pane» in the fed snapshot and the hand tab health never saw them.
 */
export function remoteSeatOf(pane: Record<string, unknown>): { seat?: string | null } {
  if (typeof pane.seat === 'string' && REMOTE_SEAT.test(pane.seat)) return { seat: pane.seat };
  const folder = typeof pane.cwd === 'string' ? /\/seats\/([^/]+)\/?$/.exec(pane.cwd)?.[1]?.toUpperCase() : undefined;
  if (folder && REMOTE_SEAT.test(folder) && typeof pane.kind === 'string' && AGENT_KINDS.has(pane.kind)) return { seat: folder };
  return pane.seat === null ? { seat: null } : {};
}

export function createFederation(deps: FederationDeps) {
  // A registered name equal to this host's name would list two hosts under one name and send its reads here.
  const hosts = deps.registry.hosts.filter((host) => host.name !== deps.localHost);
  const rejected = [...deps.registry.rejected,
    ...deps.registry.hosts.filter((host) => host.name === deps.localHost).map((host) => `${host.name}: is this host's own name`)];
  const registryNotes = (): Record<string, unknown> => ({ ...(rejected.length ? { rejectedHosts: rejected } : {}),
    ...(deps.registry.noElsUrlHosts?.length ? { noElsUrlHosts: deps.registry.noElsUrlHosts } : {}),
    ...(deps.registry.problem ? { hostsProblem: deps.registry.problem } : {}) });
  // A ref that names a remote host: `host:ws/tab/pane` (the federated address), or `host/pane` (stage 5 — a
  // registered host's name before one slash, the rest a bare pane ref on that host). The herdr marker host is never
  // remote here (its panes are read-only, answered from this machine).
  const remoteRef = (ref: string): { host: FederatedHost; pane: string } | undefined => {
    const address = parseAddress(ref);
    if (address) {
      if (address.host === '' || address.host === deps.localHost) return undefined;
      const host = hosts.find((row) => row.name === address.host && row.kind !== 'herdr');
      return host ? { host, pane: `${address.ws}/${address.tab}/${address.pane}` } : undefined;
    }
    const slash = ref.indexOf('/');
    if (slash < 1) return undefined;
    const name = ref.slice(0, slash);
    const pane = ref.slice(slash + 1);
    const host = hosts.find((row) => row.name === name && row.kind !== 'herdr');
    return host && pane !== '' && !pane.includes('/') ? { host, pane } : undefined;
  };
  const routes: Partial<Record<HostRouteKind, RemoteTabRoute>> = {
    ...(deps.postJson ? { ssh: tailnetWindowRoute(deps.postJson) } : {}),
    ...(deps.relayJson ? { relay: relayRoute(deps.relayJson) } : {}), ...deps.routes };
  const openedWorkers = new Map<string, string>();
  const mirrorOpened = (host: FederatedHost, address: string, command: readonly string[]): void => {
    const local = parseAddress(address);
    if (!deps.workerMirror || !local) return;
    try {
      const id = remoteTabWorkerId(host.name, local.ws, local.tab, local.pane);
      openedWorkers.set(`${host.name}/${local.pane}`, id); openedWorkers.set(`${host.name}/${local.ws}/${local.tab}/${local.pane}`, id);
      if (!deps.workerMirror.getWorker(id)) deps.workerMirror.registerWorker({ id, kind: 'cli', goal: `remote-tab:${host.name}`,
        command: command.join(' '), host: host.name, paneId: id, bindings: ['els-control', 'pty'] });
    } catch { /* mirror is best-effort: the pane exists either way */ }
  };
  const mirrorClosed = (host: FederatedHost, pane: string): void => {
    if (!deps.workerMirror) return;
    try {
      const local = parseAddress(pane);
      const id = local && local.host === '' ? remoteTabWorkerId(host.name, local.ws, local.tab, local.pane) : openedWorkers.get(`${host.name}/${pane}`);
      if (id && deps.workerMirror.getWorker(id)) deps.workerMirror.setActualState(id, 'done');
    } catch { /* best-effort */ }
  };
  const routeFor = (host: FederatedHost): RemoteTabRoute | undefined => routes[hostRoute(host)];
  return {
    async list(): Promise<ElsResult> {
      const localPromise = deps.askLocal({ op: 'ls' });
      const remotePromise = Promise.all(hosts.map(async (host) => {
        try {
          const answer = await deps.fetchJson(host, '/els/ls');
          const rows = answer.status === 200 ? remotePanes(answer.body, host.name) : undefined;
          const body = answer.body as { workspaces?: unknown } | null;
          const spaces = Array.isArray(body?.workspaces) ? body.workspaces : [];
          return rows ? { host, rows, spaces } : { host, error: answer.status === 200 ? 'malformed answer' : `http ${answer.status}` };
        } catch (error) {
          return { host, error: reason(error) };
        }
      }));
      const [local, remote] = await Promise.all([localPromise, remotePromise]);
      const hostRows: { name: string; reach: HostReach; reason?: string }[] = [];
      let localBody: { workspaces: unknown[]; tabs: unknown[]; panes: Record<string, unknown>[]; hqCoordinatorSeat?: string } = { workspaces: [], tabs: [], panes: [] };
      if (local.exitCode === 0) {
        localBody = JSON.parse(local.message) as typeof localBody;
        hostRows.push({ name: deps.localHost, reach: 'local' });
      } else {
        // No local server and nothing else to show: the stage-1 answer (start `els serve`), plus any hosts.json problem.
        if (hosts.length === 0) {
          const notes = [deps.registry.problem, ...rejected.map((note) => `els hosts: rejected ${note}`)].filter(Boolean);
          return notes.length ? { exitCode: local.exitCode, message: `${local.message}\n${notes.join('\n')}` } : local;
        }
        hostRows.push({ name: deps.localHost, reach: 'down', reason: local.message });
      }
      const panes: Record<string, unknown>[] = localBody.panes.map((row) => ({ ...row, host: deps.localHost, reach: 'local',
        ...(row.pane && drivePane(remoteSeatOf(row).seat) === row.pane ? { driveHolder: true } : {}),
        address: `${deps.localHost}:${String(row.address)}` }));
      const remoteWorkspaces: { id: string; name: string; host: string; reach: 'up'; role: 'coordinator' }[] = [];
      for (const result of remote) {
        if ('error' in result) { hostRows.push({ name: result.host.name, reach: 'down', reason: result.error }); continue; }
        hostRows.push({ name: result.host.name, reach: 'up' });
        for (const raw of result.spaces) {
          if (!raw || typeof raw !== 'object') continue;
          const ws = raw as Record<string, unknown>;
          if (ws.role === 'coordinator' && typeof ws.id === 'string' && /^[a-zA-Z0-9._-]+$/.test(ws.id) && typeof ws.name === 'string') {
            remoteWorkspaces.push({ id: ws.id, name: ws.name, host: result.host.name, reach: 'up', role: 'coordinator' });
          }
        }
        for (const row of result.rows) {
          panes.push({ ...row, host: result.host.name, reach: 'up',
            address: formatAddress({ host: result.host.name, ws: row.ws, tab: row.tab, pane: row.pane }) });
        }
      }
      return { exitCode: 0, message: JSON.stringify({ hosts: hostRows, ...registryNotes(),
        workspaces: localBody.workspaces, remoteWorkspaces, tabs: localBody.tabs, panes,
        ...(typeof localBody.hqCoordinatorSeat === 'string' ? { hqCoordinatorSeat: localBody.hqCoordinatorSeat } : {}) }, null, 2) };
    },

    /** `els do <address> <text>`: local → this host's owner; remote → the owner on that host (never written from here). */
    async do(ref: string, text: string, from: string): Promise<ElsResult> {
      const address = parseAddress(ref);
      if (!address) return this.doLocalOrQueue(ref, text, { op: 'do', pane: ref, text, from });
      if (address.host === '' || address.host === deps.localHost) {
        return this.doLocalOrQueue(address.pane, text, { op: 'do', pane: address.pane, text, from, at: { ws: address.ws, tab: address.tab } });
      }
      const host = hosts.find((row) => row.name === address.host);
      if (!host) return { exitCode: 1, message: `els do: host ${address.host} is not registered in els/hosts.json` };
      if (!deps.postJson) return { exitCode: 1, message: 'els do: remote input is not available here' };
      try {
        // The receiving owner shows where the line came from: «<this host>/<seat>».
        const answer = await deps.postJson(host, '/els/do', { address: `${address.ws}/${address.tab}/${address.pane}`, text, from: `${deps.localHost}/${from}` });
        const body = answer.body && typeof answer.body === 'object' ? answer.body as { message?: unknown; error?: unknown } : {};
        if (answer.status === 200) return { exitCode: 0, message: typeof body.message === 'string' ? body.message : `els do: sent to ${ref}` };
        const why = typeof body.error === 'string' ? body.error : `http ${answer.status}`;
        // Nothing was typed on any non-200: the sender may retry or pick another pane.
        return { exitCode: answer.status === 400 ? 2 : 1, message: `els do: ${address.host} refused: ${why}` };
      } catch (error) {
        return { exitCode: 1, message: `els do: ${address.host} ? ${reason(error)} (not sent)` };
      }
    },

    /** OPERATOR-DO-SEND-FALLBACK (RUN-DOCTOR #340491): a same-uid caller whose pane token cannot be proven is
     *  refused for raw typing (`do`) — and the refusal line itself names the standard path: «queue a line with
     *  `els send`». When the local owner returns exactly that refusal, the same line travels once more as the
     *  queued `send` op (LOCAL_OPERATOR_OPS · the server audits it). Any other failure is returned untouched,
     *  and a remote owner's refusal is never retried from here. */
    async doLocalOrQueue(pane: string, text: string, request: ElsRequest): Promise<ElsResult> {
      const answer = await deps.askLocal(request);
      if (answer.exitCode === 1 && answer.message === operatorFallbackRefusal('do')) {
        return deps.askLocal({ op: 'send', pane, text, line: true });
      }
      return answer;
    },

    /** STUCK-HAND-DETECTION ③ — `els status <address>` on any host: local → the owner's status; a remote pane → its screen
     *  read through the host's read window and judged here with the same rules (no live PTY clock → lastOutputAgoSec null).
     *  An unreadable remote pane = state unknown with reason «unknown-remote: …» (the caller counts it as unobserved). */
    async status(ref: string): Promise<ElsResult> {
      const address = parseAddress(ref);
      if (!address) return deps.askLocal({ op: 'status', pane: ref });
      if (address.host === '' || address.host === deps.localHost) return deps.askLocal({ op: 'status', pane: address.pane });
      const read = await this.read(ref);
      const { paneStatus } = await import('./pane-status.js');
      if (read.exitCode !== 0) {
        return { exitCode: 0, message: JSON.stringify({ pane: ref, state: 'unknown', reason: `unknown-remote: ${read.message.slice(0, 160)}`, inputEmpty: 'unknown', lastOutputAgoSec: null, tool: null, remote: address.host }) };
      }
      return { exitCode: 0, message: JSON.stringify({ ...paneStatus({ pane: ref, alive: read.screenState !== 'unavailable' && read.screenState !== 'exited', exited: read.screenState === 'exited', screen: read.message, lastOutputAt: undefined, now: Date.now() }), remote: address.host }) };
    },

    async read(ref: string, ansi = false): Promise<ElsResult> {
      const colour = ansi ? { ansi: true } : {};
      const address = parseAddress(ref);
      // A bare pane ref (id, title, pty id) is the stage-1 local read.
      if (!address) return deps.askLocal({ op: 'read', pane: ref, ...colour });
      if (address.host === '' || address.host === deps.localHost) {
        return deps.askLocal({ op: 'read', pane: address.pane, at: { ws: address.ws, tab: address.tab }, ...colour });
      }
      const host = hosts.find((row) => row.name === address.host);
      if (!host) return { exitCode: 1, message: `els read: host ${address.host} is not registered in els/hosts.json` };
      try {
        const answer = await deps.fetchJson(host, `/els/read?address=${encodeURIComponent(`${address.ws}/${address.tab}/${address.pane}`)}${ansi ? '&ansi=1' : ''}`);
        const body = answer.body && typeof answer.body === 'object' ? answer.body as { screen?: unknown; frame?: unknown; screenState?: unknown; error?: unknown } : {};
        if (answer.status === 200 && typeof body.screen === 'string') {
          const { screenState } = body;
          return { exitCode: 0, message: ansi && typeof body.frame === 'string' ? body.frame : body.screen,
            ...(screenState === 'running' || screenState === 'exited' || screenState === 'unavailable' ? { screenState } : {}) };
        }
        if (answer.status === 404) return { exitCode: 1, message: `els read: unknown pane ${ref}` };
        return { exitCode: 1, message: `els read: ${address.host} ? ${typeof body.error === 'string' ? body.error : `http ${answer.status}`}` };
      } catch (error) {
        return { exitCode: 1, message: `els read: ${address.host} ? ${reason(error)}` };
      }
    },

    /** ELS-DUMP — the pane's screen as written (ANSI colours kept) plus the plain text, on any host. A host that answers
     *  without a frame (an older build) gives the plain screen as the frame (`ansi: false`). */
    async frame(ref: string): Promise<{ ok: true; plain: string; ansi: string; coloured: boolean } | { ok: false; error: string }> {
      const address = parseAddress(ref);
      const local = !address || address.host === '' || address.host === deps.localHost;
      if (local) {
        const at = address ? { at: { ws: address.ws, tab: address.tab } } : {};
        const pane = address ? address.pane : ref;
        const [plain, ansi] = await Promise.all([deps.askLocal({ op: 'read', pane, ...at }), deps.askLocal({ op: 'read', pane, ...at, ansi: true })]);
        if (plain.exitCode !== 0) return { ok: false, error: plain.message };
        const coloured = ansi.exitCode === 0 && ansi.message !== plain.message;
        return { ok: true, plain: plain.message, ansi: coloured ? ansi.message : plain.message, coloured };
      }
      const host = hosts.find((row) => row.name === address.host);
      if (!host) return { ok: false, error: `host ${address.host} is not registered in els/hosts.json` };
      try {
        const answer = await deps.fetchJson(host, `/els/read?ansi=1&address=${encodeURIComponent(`${address.ws}/${address.tab}/${address.pane}`)}`);
        const body = answer.body && typeof answer.body === 'object' ? answer.body as { screen?: unknown; frame?: unknown; error?: unknown } : {};
        if (answer.status === 200 && typeof body.screen === 'string') {
          const coloured = typeof body.frame === 'string';
          return { ok: true, plain: body.screen, ansi: coloured ? body.frame as string : body.screen, coloured };
        }
        if (answer.status === 404) return { ok: false, error: `unknown pane ${ref} (gone)` };
        return { ok: false, error: `${address.host} ? ${typeof body.error === 'string' ? body.error : `http ${answer.status}`}` };
      } catch (error) {
        return { ok: false, error: `${address.host} ? ${reason(error)}` };
      }
    },

    /** Where the live view of `ref` goes when it is not this host (stage 5) — the caller drives the same attach
     *  client either way, so keys, colors and drawing stay one code path. */
    attachTarget(ref: string): { host: FederatedHost; pane: string } | { refused: string } | undefined {
      const remote = remoteRef(ref);
      if (remote && (hostRoute(remote.host) !== 'ssh' || !routeFor(remote.host))) return { refused: `els attach: ${remote.host.name} route ${hostRoute(remote.host)} is not available in this build` };
      return remote;
    },

    async popup(request: Extract<PopupTerminalRequest, { action: 'send' | 'keys' | 'read' | 'close' | 'focus' }>, askLocal = deps.askLocal): Promise<ElsResult> {
      const remote = remoteRef(request.pane);
      if (!remote) return askLocal(request);
      if (!deps.postJson || hostRoute(remote.host) !== 'ssh')
        return { exitCode: 1, message: `Popup terminals are unavailable on ${remote.host.name}.` };
      try {
        const answer = await deps.postJson(remote.host, '/els/popup-terminal', { ...request, pane: remote.pane });
        const body = answer.body as Partial<ElsResult> & { error?: unknown } | null;
        if ((body?.exitCode === 0 || body?.exitCode === 1 || body?.exitCode === 2) && typeof body.message === 'string')
          return { exitCode: body.exitCode, message: body.message,
            ...(body.sent === true && body.focus === 'failed' && typeof body.reason === 'string'
              ? { sent: true, focus: 'failed', reason: body.reason } : {}) };
        return { exitCode: 1, message: typeof body?.error === 'string' ? body.error : `Popup terminal request failed on ${remote.host.name}.` };
      } catch (error) {
        return { exitCode: 1, message: `Popup terminal request failed on ${remote.host.name}: ${reason(error)}` };
      }
    },

    /** `els new --host <host>[/ws]`: a registered remote host (the workspace after the slash). Undefined = not a
     *  registered remote host. */
    newTarget(word: string): { host: FederatedHost; ws?: string } | undefined {
      if (word === '') return undefined;
      const slash = word.indexOf('/');
      const name = slash < 0 ? word : word.slice(0, slash);
      const host = hosts.find((row) => row.name === name && row.kind !== 'herdr');
      if (!host) return undefined;
      if (slash < 0 || slash === word.length - 1) return { host };
      const ws = word.slice(slash + 1);
      return ws.includes('/') ? undefined : { host, ws };
    },

    /** `els new` (stage 5): no target → this host's owner; a remote host → POST /els/new there — the receiving
     *  owner decides (its allow list, its audit) and owns the pane. The defaults (workspace, cwd, shell) are the
     *  caller's. */
    async new(target: { host: FederatedHost; ws?: string } | undefined, input: { ws: string; cwd: string; command: readonly string[]; title?: string; uniqueSeat?: string; size?: { cols: number; rows: number }; showPopup?: boolean }, from: string): Promise<ElsResult> {
      const seat = input.uniqueSeat ?? input.title;
      let unique = input.uniqueSeat === undefined ? {} : { uniqueSeat: input.uniqueSeat };
      if (seat && input.cwd.endsWith('/seats/' + seat) && (await import('../seat/hand-model-enforce.js')).isHandSeat(seat)) {
        const listing = await this.list();
        if (listing.exitCode !== 0) return listing;
        const held = heldHand(seat, JSON.parse(listing.message).panes);
        if (held) return { exitCode: 1, message: held };
        unique = { uniqueSeat: seat };
      }
      if (!target) return deps.askLocal({ op: 'new', ws: input.ws, cwd: input.cwd, command: input.command, ...unique, ...(input.title ? { title: input.title } : {}), ...(input.showPopup ? { showPopup: true } : {}) });
      const route = routeFor(target.host);
      if (!route) return { exitCode: 1, message: `els new: ${target.host.name} route ${hostRoute(target.host)} is not available in this build` };
      try {
        const answer = await route.newPane(target.host, { ws: input.showPopup ? input.ws : target.ws ?? input.ws, cwd: input.cwd, command: input.command,
          ...unique, ...(input.showPopup ? { showPopup: true } : {}),
          ...(input.title ? { title: input.title } : {}), ...(input.size ? { cols: input.size.cols, rows: input.size.rows } : {}), from: `${deps.localHost}/${from}` });
        const body = answer.body && typeof answer.body === 'object' ? answer.body as { message?: unknown; error?: unknown } : {};
        if (answer.status === 200) {
          // The answer is the remote owner's created-pane JSON — the same shape a local `els new` prints, with the
          // address made federated (`host:ws/tab/pane`) so `els read` · `els attach` · `els pane close` take it as is.
          if (typeof body.message === 'string') return { exitCode: 0, message: body.message };
          const created = answer.body as Record<string, unknown>;
          const local = typeof created.address === 'string' ? parseAddress(created.address) : undefined;
          if (!input.showPopup && created.existing !== true && typeof created.address === 'string') mirrorOpened(target.host, created.address, input.command);
          return { exitCode: 0, message: JSON.stringify(local && local.host === ''
            ? { ...created, address: formatAddress({ host: target.host.name, ws: local.ws, tab: local.tab, pane: local.pane }), host: target.host.name }
            : answer.body) };
        }
        const why = typeof body.error === 'string' ? body.error : `http ${answer.status}`;
        return { exitCode: answer.status === 400 ? 2 : 1, message: `els new: ${target.host.name} refused: ${why}` };
      } catch (error) {
        return { exitCode: 1, message: `els new: ${target.host.name} ? ${reason(error)} (not created)` };
      }
    },

    /** REMOTE-PANE-SIZE: ask the owner of a remote pane to set its PTY to this viewer's pane area (the remote SIGWINCH). */
    async resize(ref: string, cols: number, rows: number, from: string): Promise<ElsResult> {
      const address = parseAddress(ref);
      if (!address || address.host === '' || address.host === deps.localHost) return { exitCode: 2, message: 'els resize: remote address required' };
      const host = hosts.find((row) => row.name === address.host);
      if (!host) return { exitCode: 1, message: `els resize: host ${address.host} is not registered in els/hosts.json` };
      if (!deps.postJson) return { exitCode: 1, message: 'els resize: remote resize is not available here' };
      try {
        const answer = await deps.postJson(host, '/els/resize', { address: `${address.ws}/${address.tab}/${address.pane}`, cols, rows, from: `${deps.localHost}/${from}` });
        const body = answer.body && typeof answer.body === 'object' ? answer.body as { message?: unknown; error?: unknown } : {};
        if (answer.status === 200) return { exitCode: 0, message: typeof body.message === 'string' ? body.message : `${cols}x${rows}` };
        return { exitCode: 1, message: `els resize: ${address.host} refused: ${typeof body.error === 'string' ? body.error : `http ${answer.status}`}` };
      } catch (error) { return { exitCode: 1, message: `els resize: ${address.host} ? ${reason(error)}` }; }
    },

    /** `els pane close <ref>` (stage 5): a bare ref or this host's address → the stage-1 close; a remote ref → the
     *  pane is closed by the owner that has it. */
    async close(ref: string, from: string): Promise<ElsResult> {
      const remote = remoteRef(ref);
      if (!remote) {
        const address = parseAddress(ref);
        if (address && address.host !== '' && address.host !== deps.localHost) {
          const known = hosts.find((row) => row.name === address.host);
          return { exitCode: 1, message: known
            ? `els close: ${known.name} panes are read and input only — close them where they live`
            : `els close: host ${address.host} is not registered in els/hosts.json` };
        }
        const request = { op: 'close', pane: ref, origin: 'cli' } as const;
        return deps.askLocal(request);
      }
      const route = routeFor(remote.host);
      if (!route) return { exitCode: 1, message: `els close: ${remote.host.name} route ${hostRoute(remote.host)} is not available in this build` };
      try {
        const answer = await route.closePane(remote.host, { address: remote.pane, from: `${deps.localHost}/${from}` });
        const body = answer.body && typeof answer.body === 'object' ? answer.body as { message?: unknown; error?: unknown } : {};
        if (answer.status === 200) {
          mirrorClosed(remote.host, remote.pane);
          return { exitCode: 0, message: typeof body.message === 'string' ? body.message : `els close: closed ${ref}` };
        }
        if (answer.status === 404) return { exitCode: 1, message: `els close: unknown pane ${ref}` };
        const why = typeof body.error === 'string' ? body.error : `http ${answer.status}`;
        return { exitCode: answer.status === 400 ? 2 : 1, message: `els close: ${remote.host.name} refused: ${why}` };
      } catch (error) {
        return { exitCode: 1, message: `els close: ${remote.host.name} ? ${reason(error)} (not closed)` };
      }
    },
  };
}
