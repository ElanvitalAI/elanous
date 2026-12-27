import { watchIdleCpu } from '../loops/tick-load.js';
import { popupShellCommand, sideShellCommand } from './cli-args.js';
import type { ShellAdapterDeps } from '../platform/default-shell.js';
import { elanWorkdirRefusalLine, loadElanWorkdirPolicy, validateElanWorkdirContract } from '../worker/workdir-contract.js';
// els server — the one owner process of the journal (`els serve`). Clients (`els ls/new/read/send`) only send
// requests over a Unix socket in the state dir; they never write the journal. Pane PTYs live in outside holder
// processes (D1a) — this server owns the journal and adopts the holders back after a restart.
// One server per state dir is the supervisor's job (launchd/systemd runs `els serve` once — OP 11-17). Ownership is
// the bound socket, taken BEFORE the journal is read:
//   - bind succeeds → this process is the owner;
//   - the path is taken and a connect succeeds (even a busy server that is slow to answer) → refuse;
//   - the path is taken and a connect is refused (a dead server's socket) → unlink → bind once more;
//   - two `serve` started at the same moment after a crash, both cleaning the dead socket, is NOT supported.

import { loopViewAgentOf } from './update-all.js';
import { createLoopViewVisibility, LOOP_VIEW_VISIBILITY_DIR } from './loop-view-visibility.js';
import { createClientLayouts } from './client-layout-server.js';
import { appendFileSync, chmodSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { createConnection, createServer, type Server, type Socket } from 'node:net';
import { homedir, hostname } from 'node:os';
import { buildCommitTime, cliBuildIdentity } from '../version/build-stamp.js';
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { dirname, basename, join } from 'node:path';
import { appendAuditLine } from '../kit/audit-ledger/index.js';
import { elanousStateRoot } from '../autopilot/state-paths.js';
import { prodInstanceRoot } from '../instance/resolve.js';
import { createOrphanIdleCheck, hasLiveServeChild, orphanScope } from './lifecycle.js';
import { loadElsLifecyclePolicy } from './lifecycle-policy.js';
import { elsHostName, elsSocketPath, elsSocketPathProblem, elsSocketTaken, elsToolSocketPath, type ElsRequest } from './protocol.js';
import { stateDirSourceForChild } from '../instance/state-dir-source.js';
import { dispatchRecordPtyOutput, dispatchStopPtyRecording } from '../capture/pty-recording.js';
import { getRecordingStore } from '../capture/recording-store.js';
import { openMsgStore } from '../msg/msg-store.js';
import { declaredFederationSeats } from '../msg/seat-mail-trust.js';
import { loadFederationLadder } from '../msg/hand-raise-ladder.js';
import { ledgerEventsPath } from '../msg/ledger-events.js';
import { createMailEventHub } from './mail-event-hub.js';
import { decodeEventLine } from './agent-events.js';
import type { AgentEventFrame } from '../agent-events/protocol.js';
import { createMailBadgeState } from './mail-badge-state.js';
import type { MailBadgeCompute } from './mail-badge-cache.js';
import { startCeoChannelWiring, type CeoChannelWiring } from './ceo-ingress-wiring.js';
import type { CeoClock } from '../agent-events/ceo-ingress.js';
import { createChildTabs, type ChildScene, type ChildSource, type ChildTabs, type ChildTabsDeps } from './child-tabs.js';
import { createCapsuleSpectatorManager, type CapsuleSpectatorManager } from './capsule-spectator.js';
import { readCeoSideAlert } from './ceo-side-alert.js';
import { ActorBindings } from './actor-binding.js';
import { BatonLease, type BatonActor, type BatonAlert } from './baton.js';
import { BatonWatch } from './baton-watch.js';
import { readUnreadCount } from '../msg/msg-store.js';
import { checkUniqueSeat } from './pane-seat-identity.js';
import { createElsCore, type ElsCore, type ElsPty, type ElsResult } from './core.js';
import { createUnifiedWorkerRegistry, type UnifiedWorkerRegistry } from './worker-registry.js';
import { openCliWorkerTab, type CliWorkerTab, type OpenCliWorker } from './cli-worker-tab.js';
import type { CliEngine, CliWorkerSession, CliWorkerSource } from '../agent-mission/cli-worker-session.js';
import { createServeElsWorkerReporter, livePaneFacts, type HostProbeAnswer } from './worker-ledger-live.js';
import type { WorkerRegistryStore } from '../nexus/worker-registry/store.js';
import type { PodTabStopHandler, PodWorkerRegistryMirror } from './pod-tab-worker.js';
import {
  createShellWorkerSessionBridge,
  getShellRegistry,
  type ShellRegistry,
  type ShellWorkerSessionBridge,
} from '../shell-runner/index.js';
import { elsJournalPath, findWorkspace, loadJournal, saveJournal } from './journal.js';
import { LAYOUT_OPS, recordLayout } from './layout-audit.js';
import { warmLoginEnv } from './login-env-handoff.js';
import { holdWorkersInProcess, startStallSweep } from '../worker/stall-door.js';
import { registryHolder } from '../nexus/worker-registry/agent-worker.js';
import { holderPty, consumeScreenSnapshot, holderStillLive, reattachHolder, restoreScreenFromSnapshot, sweepOrphanHolderResidue } from './holder.js';
import { doPolicy, startElsHttp, type ElsHttpBind } from './http.js';
import { startStallAlert, type StallAlert, type StallAlertDeps } from './stall-alert.js';
import { noteLocalViewer, dropLocalViewer, noteResize, setResizeLog, offerSizeOwner, localResizeAllowed, isSizeOwner, peopleAt, MACHINE_ACTIVITY } from './local-viewer-size.js';
import { startMailWakeWatcher, type MailWakeDeps, type MailWakeWatcher } from './mail-wake-watcher.js';
import { startElsHttpV1 } from './http-v1.js';
import { appendSendAudit, type ControlExecute } from './control.js';
import { createLineDecoder } from './wire.js';
import { serveSubscribe } from './subscribe.js';
import { createNoteEditor } from './elements/note-editor.js';
import { createOverlayRegistry, serveOverlayWatch, type OverlayRegistry, type OverlayRequest } from './overlay-registry.js';
import { createChannelHub, type ChannelCaller, type ChannelHub, type ChannelRequest } from './channel-log.js';
import { loopVoiceResolver } from './loop-voice.js';
import { createTabHostSync, hostPaneMayAct } from './element-host.js';
import { attachToast, serveElnAttach, sshFetch, type ElnAttachDeps, type ElnAttachResult } from './eln-attach.js';
import { classifySideShellLine, serveSideShell, SIDE_SHELL_WS, sideShellPair, sideShellTitle, staleSideShells, type SideShellCaller, type SideShellPorts, type SideShellRequest, type SideShellRow, type SideShellStates } from './side-shell.js';
import { forwardElnInput, type ElnInputPorts, type ElnInputRequest } from './eln-input.js';
import { loadSideShellPolicy, type SideShellPolicy } from './side-shell-policy.js';
import type { MissionWorkbenchListing } from './mission-workbench.js';
import { castFrames, loginShellWhich, missionSummary, type SideLineVerdict } from './side-mission.js';
import { cardHitlAsk, heldLineTitle } from './card-hitl.js';
import { approvalCardDir, FileApprovalCardStore } from '../hitl/store.js';
import { redactSecretText } from '../debug/secret-redaction.js';
import { createMemoStore, watchMemoClose } from './memo-store.js';
import { clearRestoredSidechat, createSidechatHub, pushSidechat, sidechatPanes, watchSidechatClose, type SidechatStream } from './sidechat-hub.js';
import { productModelCall, productWebSearch, searchSidechatStream, type SidechatToolDeps } from './sidechat-tools.js';
import { createRemoteFiles, sshRunner, type RemoteRunner } from './files-remote.js';
import { elsHostsPath, loadHostRegistry } from './hosts.js';
import { popupLayoutPolicy } from './popup-layout-policy.js';
import { operatePopupTerminal, popupPaneId } from './popup-terminal.js';
import { POPUP_WS } from './elements/term.js';
import { foregroundOf, parsePs, type Foreground } from './foreground.js';
import { createPtyByteStore, ptyBytesDir, type PtyByteChunk, type PtyByteStore } from './pty-snapshot.js';
import { audit as controlAudit, authorize, classifyShell, createControl, inputExplicitlyDenied, pinAllowList } from './control.js';
import { journalControl } from './control-cli.js';
import { peerUid } from './peer-uid.js';
import { auditOperator, localOperatorAllowed, LOCAL_OPERATOR_OPS, operatorFallbackRefusal } from './local-operator.js';
import { claudeOpMasterPeer, proxyPeerAuthority, proxyPeerVerified, readProxyGrant, recordProxyAction, proxyStateRoot } from '../proxy/proxy-identity.js';
import { CLAUDE_OP_MASTER_PANE_PREFIX, claudeOpControlAllowProof, claudeOpMasterSeat, type MasterPeerSeat } from './claude-op-master.js';
import { resolveBatonIdentity } from './baton-identity.js';
import { loadAllowList } from './control.js';
/** ELS-CLAUDE-OP-MASTER: the kernel peer (pid ⊕ pre-lookup start) → verified Claude OP session, or undefined. Injectable for test worlds. */
export type MasterPeerVerifier = (pid: number | undefined, expectStart: string | undefined) => { readonly grantId: string; readonly live: () => boolean } | undefined;
import { runtimeProcessIdentity, SeatRuntimeRegistry, type RuntimeProcess, type RuntimeClaim } from './seat-runtime.js';
import { peerPid, processIdentity, processStartStamp, baselineBeforePidLookup, resolvePeerSeatWithAnchor, resolveElsPeerSeat, resolveAncestorPane, inspectReadAncestry, verifyPanePeer, verifyPanePeerTtyless, type ProcessIdentity } from './peer-seat.js';
import { verifyLinuxFreshPeerBaseline } from './linux-peer-cred.js';

export interface ElsPeerCredDeps {
  readonly peerPid?: (socket: Socket) => number | undefined;
  readonly peerPidfdPid?: (socket: Socket) => number | undefined;
  readonly processIdentity?: (pid: number | undefined) => ProcessIdentity | undefined;
  readonly processStartStamp?: (pid: number | undefined) => string | undefined;
}
type PeerSeat = { pane: string; seat: string; anchor?: ProcessIdentity; runtimeLive?: () => boolean };
type SeatLookup = (pid: number | undefined, baseline?: ProcessIdentity) => Promise<PeerSeat | undefined> | PeerSeat | undefined;
const sameSeatGeneration = (a: PeerSeat, b: PeerSeat): boolean => {
  if (a.pane !== b.pane || a.seat !== b.seat) return false;
  if (!a.anchor && !b.anchor) return true; // Test seams without an anchor cannot recover an exited peer.
  return !!a.anchor && !!b.anchor && a.anchor.pid === b.anchor.pid && a.anchor.start === b.anchor.start
    && a.anchor.session === b.anchor.session && a.anchor.tty === b.anchor.tty;
};
import { createOutboundWebhooks } from './webhook-out.js';
import { createOsc52Scanner } from './pane-clipboard.js';

// ELS-STALE-CLIENT: this server process's build (sha + build time), read once — the code a running process executes never changes.
let serverBuildJson: string | undefined;
/** ELS-SIDEBAR-INCREMENTAL: stamp the listing's content rev into the outgoing JSON — `{…, "rev":"<16 hex>"}`. */
function withRev(message: string, rev: string): string {
  if (!message.trimEnd().endsWith('}')) return message;
  const body = message.trimEnd();
  return `${body.slice(0, -1)}${body.endsWith('{}') ? '' : ','}"rev":${JSON.stringify(rev)}}`;
}

const refreshShaByServer = new WeakMap<ElsCore, string>();
function serverBuildStamp(): string {
  if (serverBuildJson === undefined) {
    try { const build = cliBuildIdentity(); const builtAt = buildCommitTime(build); serverBuildJson = JSON.stringify({ sha: build.sha, ...(builtAt !== undefined ? { builtAt } : {}) }); }
    catch { serverBuildJson = ''; }
  }
  return serverBuildJson;
}
function withServerBuild(message: string, core: ElsCore): string {
  const build = serverBuildStamp();
  if (!build || !message.trimEnd().endsWith('}')) return message;
  const refreshSha = refreshShaByServer.get(core);
  const body = message.trimEnd();
  return `${body.slice(0, -1)}${body.endsWith('{}') ? '' : ','}"serverBuild":${build}${refreshSha ? `,"clientRefreshSha":${JSON.stringify(refreshSha)}` : ''}}`;
}

// The socket paths, host name and request protocol live in src/els/protocol.ts (CHAIN-CUT-10) — clients import that
// leaf instead of this server module; re-exported here unchanged.
export {
  elsHostName, elsSocketPath, elsSocketPathProblem, elsSocketTaken, elsToolSocketPath, type ElsRequest,
} from './protocol.js';

// 출처: a request line is a small JSON object (a pane ref, a command line or a short text to type); anything larger is
// not a client of this server.
const MAX_REQUEST_CHARS = 1 << 20;
// Bound per-line object overhead while authentication or attach readiness is pending.
const MAX_PENDING_LINES = 4096;


const RESULTS_MAX_BYTES = 256 * 1024;
const childTabsOf = new WeakMap<ElsCore, ChildTabs>();
const capsulesOf = new WeakMap<ElsCore, CapsuleSpectatorManager>();
/** CLI-WORKER-ADAPTER-5 · CLI-WORKER-SOCKET-COMMANDS: the server's CLI worker tabs — `new {cli}` opens one (spawn the CLI child →
 *  a registry worker tab) and `cli-worker` drives it through the tab handle the server keeps by pane (startElsServer). */
interface CliWorkerDoor {
  open(input: { engine: CliEngine; ws: string; cwd: string; title: string; owner: string }): Promise<ElsResult>;
  owner(pane: string): string | undefined;
  drive(request: Extract<ElsRequest, { op: 'cli-worker' }>, from: string): Promise<ElsResult>;
}
const cliWorkersOf = new WeakMap<ElsCore, CliWorkerDoor>();
/** ELS-SIDECHAT-SEARCH: the search tools' facts — vault (config obsidian.vault), the journal lastFocus pane's folder, web. */
function sidechatToolDeps(core: ElsCore): SidechatToolDeps {
  return {
    vault: () => { try { return (require('../user-config.js') as typeof import('../user-config.js')).getUserConfig().obsidian?.vault; } catch { return undefined; } },
    cwd: () => {
      try {
        const listed = JSON.parse(core.list().message) as { panes?: Array<{ pane: string; cwd?: string }>; lastFocus?: { paneId?: string } };
        return listed.panes?.find((row) => row.pane === listed.lastFocus?.paneId)?.cwd;
      } catch { return undefined; }
    },
    web: productWebSearch,
  };
}
/** ELS-ZAXIS: one overlay registry per server core (memory ⊕ <els>/overlays.json). */
const overlaysOf = new WeakMap<ElsCore, OverlayRegistry>();

function hidePopup(core: ElsCore, pane: string): void {
  const overlays = overlaysOf.get(core);
  for (const layer of overlays?.stack().layers ?? []) {
    if (layer.kind === 'term' && (layer.props as { pane?: string } | undefined)?.pane === pane)
      overlays?.apply({ action: 'close', id: layer.id });
  }
}

function popupCommandApproval(core: ElsCore, stateRoot: string, pane: string, caller: string | undefined, policy: SideShellPolicy) {
  const cards = new FileApprovalCardStore(approvalCardDir(stateRoot));
  const asks = sideAskMap(core);
  return cardHitlAsk({
    ttlMs: policy.cardTtlMs,
    title: request => heldLineTitle(request),
    store: {
      open: card => {
        const opened = cards.open({ ...card, ...(caller ? { pane: caller } : {}) });
        asks.set(opened.approvalId, { title: opened.title, ...(caller ? { tab: caller } : {}), shell: pane, expiresAt: opened.expiresAt });
        overlaysOf.get(core)?.apply({ action: 'open', kind: 'toast', props: { text: 'Approve this popup command with Ctrl+B V, or reject with Ctrl+B D.', level: 'warning' } });
        return opened;
      },
      answerOf: id => cards.answerOf(id),
      close: (id, by) => cards.close(id, by),
    },
    log: (event, data) => {
      if ((event === 'card-answered' || event === 'card-closed') && typeof data.approvalId === 'string') asks.delete(data.approvalId);
    },
  });
}

function requestPopupFocus(core: ElsCore, pane: string, awaitingEnter: boolean, manual = false): ElsResult | undefined {
  const overlays = overlaysOf.get(core);
  if (!overlays) return undefined;
  const layers = overlays.stack().layers.filter(layer => layer.kind === 'term');
  const existing = layers.filter(layer => (layer.props as { pane?: string } | undefined)?.pane === pane).at(-1);
  // Keep another visible terminal's PTY bound to its layer while a viewer may be typing in it.
  const key = existing?.key ?? (layers.length ? pane : undefined);
  return overlays.apply({ action: 'open', kind: 'term', ...(key ? { key } : {}), props: { pane },
    ...(existing?.ownerWorkspace ? { ws: existing.ownerWorkspace } : {}),
    ...(existing?.ownerViewerId ? { viewerId: existing.ownerViewerId } : {}),
  }, { awaitingEnter, takeFocus: manual || overlays.cliPopupAutofocus });
}

/** Publish the request for the desktop; its typing protection still decides when to take focus. */
function focusPreparedPopup(core: ElsCore, pane: string, manual: boolean): ElsResult {
  if (!manual && overlaysOf.get(core)?.cliPopupAutofocus === false) return { exitCode: 0, message: '' };
  if (!core.paneIsLive(pane)) return { exitCode: 1, message: 'Popup terminal is no longer live.' };
  try {
    return requestPopupFocus(core, pane, true, manual) ?? { exitCode: 1, message: 'Popup terminal overlays are unavailable.' };
  } catch {
    return { exitCode: 1, message: 'Could not publish the popup focus request.' };
  }
}

function showPopup(core: ElsCore, made: ElsResult): ElsResult {
  if (made.exitCode !== 0) return made;
  const { pane } = JSON.parse(made.message) as { pane: string };
  const shown = requestPopupFocus(core, pane, false);
  if (shown?.exitCode === 0) return made;
  core.close(pane);
  return shown ?? { exitCode: 1, message: 'Could not show the popup terminal.' };
}
/** ELS-CHANNEL P0: one channel hub per server core (memory ⊕ <els>/channels/*.jsonl). */
const channelsOf = new WeakMap<ElsCore, ChannelHub>();
/** ELS-SIDE-SHELL-PTY-LOOP: one side shell memory per server core, and the foreground probe's tick (its start time) —
 *  the side shell's «command ended» check rides the existing 1 s probe, never a timer of its own. */
const sideShellStates = new WeakMap<ElsCore, SideShellStates>();
const sideShellProbes = new WeakMap<ElsCore, { at: number; readonly listeners: Set<(at: number) => void> }>();
const sideShellStateOf = (core: ElsCore): SideShellStates => { let states = sideShellStates.get(core); if (!states) { states = new Map(); sideShellStates.set(core, states); } return states; };
const sideShellProbeOf = (core: ElsCore): { at: number; readonly listeners: Set<(at: number) => void> } => { let probe = sideShellProbes.get(core); if (!probe) { probe = { at: 0, listeners: new Set() }; sideShellProbes.set(core, probe); } return probe; };
/** PR2 test seams for the side shell's mission actions (startElsServer `sideShell`): the mission work root (never the real
 *  hand root in a test), the PATH lookup, the secret store. Absent = the real ones. */
export interface SideShellSeams {
  readonly missionRoot?: string;
  readonly which?: (names: readonly string[]) => Promise<ReadonlyMap<string, string>>;
  readonly secret?: (name: string) => Promise<string | undefined>;
}
const sideShellSeams = new WeakMap<ElsCore, SideShellSeams>();
const shellDepsOf = new WeakMap<ElsCore, ShellAdapterDeps>();
/** PR2: the side shell's open approval cards (memory only) — `els ls` shows them (sideAsks) so the els owner view can answer. */
const sideAskCards = new WeakMap<ElsCore, Map<string, { readonly title: string; readonly tab?: string; readonly shell: string; readonly expiresAt: number }>>();
const sideAskMap = (core: ElsCore): Map<string, { readonly title: string; readonly tab?: string; readonly shell: string; readonly expiresAt: number }> => {
  let map = sideAskCards.get(core);
  if (!map) { map = new Map(); sideAskCards.set(core, map); }
  return map;
};
/** The open side-shell cards for `els ls` (expired or answered ones dropped), or undefined when none. */
function openSideAsks(core: ElsCore, stateRoot: string): Array<{ readonly id: string; readonly title: string; readonly tab?: string; readonly shell: string }> | undefined {
  const map = sideAskCards.get(core);
  if (!map?.size) return undefined;
  const store = new FileApprovalCardStore(approvalCardDir(stateRoot));
  const now = Date.now();
  for (const [id, card] of [...map]) if (card.expiresAt <= now || store.answerOf(id)) map.delete(id);
  return map.size ? [...map].map(([id, card]) => ({ id, title: card.title, ...(card.tab ? { tab: card.tab } : {}), shell: card.shell })) : undefined;
}
/** PR2: the side shells' running missions for `els ls` (sideMissions · keyed by the shell pane), or undefined when none. */
function sideMissionSummaries(core: ElsCore, finished = false): MissionWorkbenchListing['sideMissions'] {
  const out: NonNullable<MissionWorkbenchListing['sideMissions']> = Object.fromEntries(
    [...(sideShellStates.get(core) ?? [])].flatMap(([pane, state]) => {
      const completed = finished && !state.mission ? state.completed : undefined;
      const mission = finished ? completed?.mission : state.mission;
      return mission ? [[pane, {
        ...missionSummary(mission), startedAt: mission.startedAt, steps: mission.steps,
        recording: state.recording ? 'recording' : mission.recording ? 'saved' : 'idle',
        recordingStartedAt: mission.recordingStartedAt, recordingEndedAt: mission.recordingEndedAt,
        ...(completed ? { endedAt: completed.endedAt, artifacts: completed.files.map(path => basename(path)) }
          : mission.recording ? { artifacts: [basename(mission.recording), ...(mission.video ? [basename(mission.video)] : [])] } : {}),
      }]] : [];
    }),
  );
  return Object.keys(out).length ? out : undefined;
}
/** The els owner view's y/n on a side-shell card: only a card this server's side-shell door opened, answered through the card
 *  store's single answer door (surface tui) — the door sees it on its next poll; a second answer anywhere is refused. */
function answerSideAsk(core: ElsCore, stateRoot: string, request: { readonly id?: unknown; readonly approve?: unknown }): ElsResult {
  const id = typeof request.id === 'string' ? request.id : '';
  const known = sideAskCards.get(core)?.get(id);
  if (!known || typeof request.approve !== 'boolean') return { exitCode: 1, message: JSON.stringify({ ok: false, message: 'No side shell approval is waiting with that id' }) };
  const got = new FileApprovalCardStore(approvalCardDir(stateRoot)).answer({ approvalId: id, approved: request.approve, surface: 'tui', by: 'tui:els-owner' });
  sideAskCards.get(core)?.delete(id);
  if (got.accepted) return { exitCode: 0, message: JSON.stringify({ ok: true, id, approved: request.approve }) };
  return { exitCode: 1, message: JSON.stringify({ ok: false, id, reason: got.reason, message: got.reason === 'already-answered' ? 'Already answered on another screen' : `Not answered (${got.reason})` }) };
}
function sideShellProbed(core: ElsCore, startedAt: number): void {
  const probe = sideShellProbes.get(core);
  if (!probe) return;
  probe.at = Math.max(probe.at, startedAt);
  for (const listener of [...probe.listeners]) { try { listener(startedAt); } catch { /* a waiter never breaks the probe */ } }
}
function listedRows(core: ElsCore): SideShellRow[] {
  try { return (JSON.parse(core.list().message) as { panes?: SideShellRow[] }).panes ?? []; } catch { return []; }
}
/** ELN-INPUT-API §4 «고아 0»: close a tab's side shell once its tab is gone, and any side shell idle past the policy — a shell
 *  still running something is closed with one toast line. Runs on the core's change event (debounced) and the reap tick. */
function sweepSideShells(core: ElsCore): void {
  let policy: SideShellPolicy;
  try { policy = loadSideShellPolicy(); } catch { return; }
  const rows = listedRows(core) as Array<SideShellRow & { readonly lastEventAtMs?: number }>;
  const alive = new Set(rows.filter((row) => row.state !== 'exited').map((row) => row.pane));
  const stale = staleSideShells(rows, {
    tabAlive: (pane) => alive.has(pane),
    lastOutputAt: (pane) => rows.find((row) => row.pane === pane)?.lastEventAtMs,
    busy: (pane) => { const kind = core.foregroundKind(pane); return kind !== undefined && kind !== 'shell'; },
    now: Date.now(), idleMs: policy.idleCloseMinutes * 60_000,
  });
  for (const one of stale) {
    if (one.busy) queueMicrotask(() => { overlaysOf.get(core)?.apply({ action: 'open', kind: 'toast', props: { text: `Closed a side shell (${one.reason === 'tab-closed' ? 'its tab closed' : 'idle'}) — it was still running ${core.foregroundKind(one.pane) ?? 'a program'}`, level: 'warning' } }); });
    core.close(one.pane, one.reason === 'tab-closed' ? 'side shell: its tab closed' : 'side shell: idle');
    sideShellStates.get(core)?.delete(one.pane);
  }
}
const sideSweepPending = new WeakSet<ElsCore>();
/** The change event fires for every structural change: one sweep a second at most. */
function scheduleSideSweep(core: ElsCore): void {
  if (sideSweepPending.has(core)) return;
  sideSweepPending.add(core);
  const timer = setTimeout(() => { sideSweepPending.delete(core); sweepSideShells(core); }, 1_000);
  (timer as { unref?: () => void }).unref?.();
}
/** Does this pane run eln in its foreground right now (the last foreground probe)? */
function sideShellCallerRunsEln(core: ElsCore, pane: string): boolean {
  return core.foregroundKind(pane) === 'eln';
}
/** The side-shell op's server facts: the listing, a new side shell, the door (danger table ⊕ policy → one approval card
 *  keyed to the asking eln tab · audit · bracketed paste + Enter), ctrl+c, screens, the output stream, the probe tick,
 *  artifacts under <state>/artifacts/side-shell, eln-attach and the secret redactor. */
function sideShellPorts(core: ElsCore, stateRoot: string, policy: SideShellPolicy, uid: number | undefined): SideShellPorts {
  const elsDir = dirname(elsSocketPath(stateRoot));
  const seams = sideShellSeams.get(core);
  const toast = (text: string, level: 'info' | 'warning' | 'error'): void => { queueMicrotask(() => { overlaysOf.get(core)?.apply({ action: 'open', kind: 'toast', props: { text: text.slice(0, 190), level } }); }); };
  let store: FileApprovalCardStore | undefined;
  try { store = new FileApprovalCardStore(approvalCardDir(stateRoot)); } catch { store = undefined; }
  return {
    policy,
    now: Date.now,
    rows: () => listedRows(core),
    create: async (cwd, pair) => {
      const made = core.newPane({ ws: SIDE_SHELL_WS, cwd, command: sideShellCommand(shellDepsOf.get(core)), title: sideShellTitle(pair) });
      if (made.exitCode !== 0) return undefined;
      try { const pane = (JSON.parse(made.message) as { pane?: unknown }).pane; return typeof pane === 'string' ? pane : undefined; } catch { return undefined; }
    },
    door: (input) => {
      const caller = input.caller;
      const cards = store;
      const asks = sideAskMap(core);
      // PR2: the verdict may name the card's head (over the mission budget); otherwise «Run in the side shell».
      let head: string | undefined;
      // The card belongs to the asking eln tab: its desktop/PWA Agents row shows Approve/Reject (the side shell is never listed);
      // the els owner view sees it in `els ls` (sideAsks) and answers with ctrl+b v / d.
      const hitl = cards ? cardHitlAsk({
        store: {
          open: (card) => {
            const opened = cards.open({ ...card, ...(caller.pane ? { pane: caller.pane } : {}) });
            asks.set(opened.approvalId, { title: opened.title, ...(caller.pane ? { tab: caller.pane } : {}), shell: input.pane, expiresAt: opened.expiresAt });
            return opened;
          },
          answerOf: (id) => cards.answerOf(id),
          close: (id, by) => { asks.delete(id); return cards.close(id, by); },
        },
        ttlMs: policy.cardTtlMs,
        title: (request) => `${head ?? 'Run in the side shell'}: ${heldLineTitle(request).replace(/^Run: /, '')}`,
        log: (event, data) => {
          if (event === 'card-opened') toast('Approval needed: the eln wants to run a line in the side shell — ctrl+b v approve · d reject, or its Agents row / Telegram', 'warning');
          if ((event === 'card-answered' || event === 'card-closed') && typeof data.approvalId === 'string') asks.delete(data.approvalId);
        },
      }) : undefined;
      const door = createControl({
        stateDir: elsDir,
        ...(hitl ? { hitl } : {}),
        classify: (line) => { const verdict: SideLineVerdict = input.classify ? input.classify(line) : classifySideShellLine(line, policy.ask); head = verdict.title; return verdict; },
        execute: async (run) => core.machineInput(run.target.pane, `${run.text ?? ''}\r`),
      });
      return door.run({
        principal: caller.human ? { id: uid === undefined ? 'local' : `local:${uid}`, kind: 'cli' } : { id: `els-pane:${caller.pane ?? ''}`, kind: 'eln', ...(caller.pane ? { callerPane: caller.pane } : {}) },
        from: caller.human ? 'side-shell:person' : 'SideShell',
        action: 'do',
        target: { workspace: core.workspaceOf(input.pane)?.id ?? SIDE_SHELL_WS, pane: input.pane, shell: true },
        text: input.text,
      });
    },
    interrupt: async (pane) => core.input(pane, '\x03'),
    screen: async (pane) => { const read = await core.read(pane); return read.exitCode === 0 ? read.message : ''; },
    page: async (pane, back) => { const frame = await core.frame(pane, back); return frame.exitCode === 0 ? frame.message : ''; },
    onOutput: (pane, cb) => core.onOutput(pane, cb),
    onProbe: (cb) => { const probe = sideShellProbeOf(core); probe.listeners.add(cb); return { dispose: () => { probe.listeners.delete(cb); } }; },
    foreground: (pane) => { const kind = core.foregroundKind(pane); return { ...(kind ? { kind } : {}), probedAt: sideShellProbeOf(core).at }; },
    save: (name, body) => {
      const dir = join(stateRoot, 'artifacts', 'side-shell');
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const path = join(dir, name);
      writeFileSync(path, body, { mode: 0o600 });
      return path;
    },
    // ELN-INPUT-API: the files go to the eln's input API in ONE request (chips, queued while the person types); an eln without
    // it gets «@path» each.
    attach: async (pane, paths) => {
      const got = await forwardElnInput(elnInputPorts(core, stateRoot), pane, { op: 'eln-input', action: 'attach', paths: [...paths], source: 'side-shell' });
      const title = listedRows(core).find((row) => row.pane === pane)?.title ?? pane;
      return got.ok ? { ok: true, pane, title, mode: 'path', bytes: 0, runtime: 'eln', ...(got.queued ? { queued: true } : {}) } as ElnAttachResult
        : { ok: false, reason: 'deliver-failed', message: String(got.message ?? got.code ?? 'not attached') };
    },
    redact: redactSecretText,
    // ── PR2 · the mission workbench (src/els/side-mission.ts) ──
    missionDir: () => {
      const { loadHandWorkspacePolicy, makeJobScratch } = require('../kit/hand-workspace/index.js') as typeof import('../kit/hand-workspace/index.js');
      const root = seams?.missionRoot;
      return makeJobScratch('mission', root ? { policy: { ...loadHandWorkspacePolicy(), root, hostRoots: {} } } : {});
    },
    which: seams?.which ?? ((names) => loginShellWhich(names, { ...(process.env.SHELL ? { shell: process.env.SHELL } : {}), timeoutMs: policy.need.checkTimeoutMs })),
    secret: seams?.secret ?? (async (name) => (require('../nexus/config/secrets/index.js') as typeof import('../nexus/config/secrets/index.js')).getSecretAsync(name)),
    secretsDir: join(elsDir, 'side-shell-secrets'),
    scriptsDir: join(stateRoot, 'side-shell', 'scripts'),
    record: {
      start: async (pane) => {
        if (recordings.get(core)?.has(pane)) return { ok: false, message: 'the side shell is already being recorded' };
        const got = startPaneRecording(core, stateRoot, pane, pane);
        return got.exitCode === 0 ? { ok: true } : { ok: false, message: got.message.replace(/^els record: /, '') };
      },
      stop: async (pane, clean) => {
        const live = recordings.get(core)?.get(pane);
        if (!live) return { ok: false, message: 'the side shell is not being recorded' };
        const got = stopPaneRecording(core, stateRoot, live, clean);
        if (got.exitCode !== 0) return { ok: false, message: got.message.replace(/^els record: /, '') };
        return { ok: true, path: String((JSON.parse(got.message) as { path?: unknown }).path) };
      },
    },
    video: (castPath) => renderCastVideo(castPath, policy),
    snapshot: async (pane) => {
      const got = await snapshotPane(core, stateRoot, pane);
      return got.exitCode === 0 ? { ok: true, path: String((JSON.parse(got.message) as { path?: unknown }).path) } : { ok: false, message: got.message.replace(/^els snapshot: /, '') };
    },
  };
}
/** PR2 · `record stop`: an mp4 beside the .cast when ffmpeg is on PATH (src/capture/encoders/mp4.ts) — frames sampled from the
 *  cast (policy record.mp4_fps · mp4_max_frames). The answer waits at most record.render_wait_ms; a slower render keeps going
 *  and lands at the same path. Never a failure: no ffmpeg or a broken render is one line. */
async function renderCastVideo(castPath: string, policy: SideShellPolicy): Promise<{ readonly path?: string; readonly note?: string }> {
  const { encodeMp4, probeFfmpeg } = require('../capture/encoders/mp4.js') as typeof import('../capture/encoders/mp4.js');
  let ffmpeg: string | undefined;
  try { ffmpeg = await probeFfmpeg(); } catch { ffmpeg = undefined; }
  if (!ffmpeg) return { note: 'ffmpeg is not installed — no mp4 (the .cast plays with asciinema)' };
  const path = castPath.replace(/\.cast$/, '.mp4');
  const render = (async (): Promise<{ readonly path?: string; readonly note?: string }> => {
    const frames = castFrames(readFileSync(castPath, 'utf8'), { fps: policy.record.mp4Fps, maxFrames: policy.record.mp4MaxFrames });
    const video = await encodeMp4({ frames: frames.frames.map((ansi) => ({ ansi })), dims: { cols: frames.cols, rows: frames.rows }, fps: policy.record.mp4Fps, ffmpegPath: ffmpeg });
    writeFileSync(path, video, { mode: 0o600 });
    return { path };
  })().catch((error: unknown) => ({ note: `mp4 not rendered: ${error instanceof Error ? error.message.slice(0, 120) : 'error'}` }));
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<{ readonly note: string }>((resolve) => { timer = setTimeout(() => resolve({ note: `the mp4 is still rendering — it will appear at ${path}` }), policy.record.renderWaitMs); });
  try { return await Promise.race([render, late]); } finally { if (timer) clearTimeout(timer); }
}
/** ELN-INPUT-API: the forwarder's server facts — this els folder, the peer check (the process listening on the pane's input
 *  socket descends from that pane's own process) and the «@path» paste for a pane without the API. */
function elnInputPorts(core: ElsCore, stateRoot: string): ElnInputPorts {
  return {
    elsDir: dirname(elsSocketPath(stateRoot)),
    peerPid,
    verifyPeer: async (pane, pid) => {
      if (pid === undefined) return false;
      const hit = await resolveAncestorPane(pid, processIdentity(pid), core.shellPids());
      return hit?.pane === pane;
    },
    pasteAttach: async (pane, path, source) => {
      const got = await serveElnAttach(elnAttachDeps(core, dirname(elsJournalPath(stateRoot))), { path, source, pane });
      return got.ok ? { ok: true } : { ok: false, message: got.message };
    },
  };
}
/** The eln tab a side shell belongs to (its title `side-shell:<pane>`), when `pane` is a side shell. */
const pairOfPane = (core: ElsCore, pane: string | undefined): string | undefined => pane ? sideShellPair(listedRows(core).find((row) => row.pane === pane)?.title) : undefined;
/** ELN-INPUT-API: the eln-input target — the named pane, or (none named) the caller side shell's own eln tab. */
function elnInputTarget(core: ElsCore, request: { readonly pane?: unknown }, callerPane: string | undefined): string | undefined {
  if (typeof request.pane === 'string' && request.pane) return core.paneExists(request.pane);
  return pairOfPane(core, callerPane ? core.paneExists(callerPane) : undefined);
}
/** ELS-ATTACH: the attach op's server facts — the listing, the machine-input paste (never Enter: the adapter's text has
 *  none, and serveElnAttach refuses one), the vault, this els state folder (remote cache), ssh for host:/path files. */
function elnAttachDeps(core: ElsCore, stateDir: string): ElnAttachDeps {
  return { stateDir, fetchRemote: sshFetch,
    listing: () => JSON.parse(core.list().message) as ReturnType<ElnAttachDeps['listing']>,
    insert: (pane, text) => core.machineInput(pane, text, true),
    vault: () => { try { return (require('../user-config.js') as typeof import('../user-config.js')).getUserConfig().obsidian?.vault; } catch { return undefined; } } };
}
/** ELS-TAKEOUT: a md file in a new read-only viewer tab (`elanous side obsidian --file <md>`) in the workspace the person
 *  last focused (the journal's lastFocus — the owner view records it). The same program that runs this server runs the
 *  viewer (the test universe's tree in a test run, the installed elanous in production). Returns an error line, or
 *  undefined when the tab opened. */
function openViewerTab(core: ElsCore, file: string, title: string): string | undefined {
  let ws: string | undefined;
  try {
    const listed = JSON.parse(core.list().message) as { workspaces?: Array<{ id: string; name: string }>; lastFocus?: { workspaceId?: string } };
    ws = listed.workspaces?.find((row) => row.id === listed.lastFocus?.workspaceId)?.name ?? (listed.workspaces?.length === 1 ? listed.workspaces[0]!.name : undefined);
  } catch { ws = undefined; }
  if (!ws) return 'no workspace in view';
  const script = process.argv[1] ?? '';
  const self = /elanous(\.mjs|\.ts|\.js)?$/.test(script) && script !== process.execPath ? [process.execPath, script] : ['elanous'];
  const opened = core.newPane({ ws, cwd: dirname(file), command: [...self, 'side', 'obsidian', '--file', file], title });
  return opened.exitCode === 0 ? undefined : opened.message.slice(0, 120);
}
// #38610 REVIEW must ① — the outbound webhooks this owner server runs, on the real boot path.
const webhookOutOf = new WeakMap<ElsCore, ReturnType<typeof createOutboundWebhooks>>();
const childEventSeqs = new WeakMap<ElsCore, Map<string, number>>();

/**
 * #38610 REVIEW must ① — the real agent-event production point: a child lifecycle line this server
 * just produced is fanned out to every subscribed outbound webhook, non-blocking and fire-and-forget
 * (a webhook that fails, hangs or dies never slows the event flow and never kills the owner).
 */
function emitChildWebhook(core: ElsCore, request: Extract<ElsRequest, { op: 'child' }>): void {
  const webhooks = webhookOutOf.get(core);
  if (!webhooks) return;
  try {
    const seqs = childEventSeqs.get(core) ?? new Map<string, number>();
    childEventSeqs.set(core, seqs);
    const pane = request.id ? `child:${request.id}` : request.ws ? `ws:${request.ws}` : 'child';
    const seq = (seqs.get(pane) ?? 0) + 1;
    seqs.set(pane, seq);
    void webhooks.deliver({ op: 'event', v: 1, pane, seq, at: Date.now(), event: { kind: 'child', action: request.action, ...(typeof request.ok === 'boolean' ? { ok: request.ok } : {}) } })
      .catch(() => { /* a delivery failure is audited and dead-lettered inside; never the owner's problem */ });
  } catch { /* the webhook fan-out never breaks the child path */ }
}
export function dispatchChild(tabs: ChildTabs, r: Extract<ElsRequest, { op: 'child' }>): ElsResult {
  const id = r.id ?? '';
  switch (r.action) {
    case 'start': return tabs.start({ id, ws: r.ws ?? '', source: r.source ?? 'harness', label: r.label ?? '',
      ...(r.cwd ? { cwd: r.cwd } : {}), ...(r.parent ? { parent: r.parent } : {}), ...(r.immediateTab ? { immediateTab: true } : {}) });
    case 'progress': return tabs.progress(id, r.line ?? '');
    case 'status': return tabs.status(id, r.state ?? 'working', r.line ?? '');
    case 'end': return typeof r.ok === 'boolean' ? tabs.end(id, r.ok, r.summary ?? '') : { exitCode: 2, message: 'els child: end needs ok true|false' };
    case 'scene': return r.scene ? tabs.scene(id, r.scene) : { exitCode: 2, message: 'els child: scene needs a scene' };
    case 'pin': return tabs.pin(id);
    case 'unpin': return tabs.unpin(id);
    case 'dismiss': return tabs.dismiss(id);
    case 'tree': return { exitCode: 0, message: JSON.stringify(tabs.tree(r.ws ?? '')) };
    case 'summary': return { exitCode: 0, message: tabs.summary(r.ws ?? '') };
    default: return { exitCode: 2, message: 'els child: unknown action' };
  }
}

/**
 * ELS-ORCH-TA-WORKER: dispatch a verified pane's `op: 'event'` `kind: 'child'` frame to the server's
 * child-tabs registry, strictly scoped to that pane's own workspace (fail-closed on cross-workspace refs).
 */
function dispatchChildEvent(
  core: ElsCore,
  paneId: string,
  ev: Extract<AgentEventFrame['event'], { kind: 'child' }>,
): ElsResult {
  const tabs = childTabsOf.get(core);
  // ChildTabs keys workspace rows by their display name (for example `HQ`); use the pane's
  // journal-authoritative workspace name, not its opaque UUID, so tree/read APIs see the events.
  const ws = core.workspaceOf(paneId)?.name;
  if (!tabs || !ws) return { exitCode: 1, message: 'event: child pane workspace not found' };
  const workspaceId = (ref: string | undefined): string | undefined => {
    if (!ref) return undefined;
    try {
      const listed = JSON.parse(core.list().message) as { workspaces?: Array<{ id: string; name: string }> };
      return listed.workspaces?.find((w) => w.id === ref || w.name === ref)?.id;
    } catch { return undefined; }
  };
  let req: Extract<ElsRequest, { op: 'child' }>;
  if (ev.action === 'start') {
    if (ev.parent) {
      const parentWs = workspaceId(tabs.workspaceOf(ev.parent));
      if (!parentWs || parentWs !== workspaceId(ws)) return { exitCode: 1, message: 'event: child parent outside pane workspace' };
    }
    req = {
      op: 'child', action: 'start', id: ev.id, ws, source: ev.source ?? 'graph', label: ev.label ?? ev.id,
      ...(ev.parent ? { parent: ev.parent } : {}),
      ...(ev.cwd ? { cwd: ev.cwd } : {}),
      ...(ev.immediateTab ? { immediateTab: true } : {}),
    };
  } else {
    const ownerWs = workspaceId(tabs.workspaceOf(ev.id));
    if (!ownerWs || ownerWs !== workspaceId(ws)) return { exitCode: 1, message: 'event: child outside pane workspace' };
    if (ev.action === 'progress') {
      req = { op: 'child', action: 'progress', id: ev.id, line: ev.line ?? '' };
    } else if (ev.action === 'status') {
      req = { op: 'child', action: 'status', id: ev.id, state: ev.state ?? 'working', ...(ev.line ? { line: ev.line } : {}) };
    } else {
      if (typeof ev.ok !== 'boolean') return { exitCode: 2, message: 'event: child end needs ok true|false' };
      req = { op: 'child', action: 'end', id: ev.id, ok: ev.ok, summary: ev.summary ?? '' };
    }
  }
  const result = dispatchChild(tabs, req);
  if (result.exitCode === 0) emitChildWebhook(core, req);
  return result;
}

// `els record`: pane -> the live recording and the dispose of its PTY tap (classic dispatch creates the recorder, this
// host pipes the pane's output in). A second `els record <pane>` stops it and saves the .cast; a server close drains the map.
// Contract (JUD-B #114149): the recordings map is looked up BEFORE the pane's existence is, by the pane id or by the exact
// ref the recording was started with, so «record → close pane → record» still returns the path of the saved .cast and
// leaves the store empty (a closed pane never strands its recording). The server snapshots its workspace and owner seat at
// start; a matching seat or the original pane credential can stop it, while another seat is denied. A pane that merely exits stays in the journal, so
// the same call stops it. Server close stops the recording and forgets it WITHOUT saving a .cast (nothing to answer to).
type LiveRecording = { recordingId: string; paneId: string; refs: ReadonlySet<string>; ownerSeat?: string; workspace?: string; dispose: () => void };
const recordings = new WeakMap<ElsCore, Map<string, LiveRecording>>();

function recordingFor(core: ElsCore, ref: string): LiveRecording | undefined {
  const resolved = core.paneExists(ref);
  return [...(recordings.get(core)?.values() ?? [])].find(r => resolved === undefined
    ? r.paneId === ref || r.refs.has(ref) : r.paneId === resolved);
}

/** Server close: every recording still running is stopped (its handle ends) and its store entry removed, not just its tap released. */
function disposeRecordings(core: ElsCore): void {
  const store = getRecordingStore();
  for (const live of recordings.get(core)?.values() ?? []) {
    try { live.dispose(); } catch { /* a tap that is already gone */ }
    try { dispatchStopPtyRecording({ recordingId: live.recordingId }, store); } catch { /* already stopped */ }
    store.forget(live.recordingId);
  }
  recordings.delete(core);
}

/** `els record` start (also the side shell's `record start`): tap the pane's PTY output into a new asciicast recorder. */
function startPaneRecording(core: ElsCore, stateRoot: string, paneId: string, ref: string): ElsResult {
  const store = getRecordingStore();
  const size = core.paneSize(paneId);
  const out = dispatchRecordPtyOutput({ source: { paneId }, cols: size.cols, rows: size.rows }, store);
  const entry = store.get(out.recordingId);
  const tap = entry ? core.onOutput?.(paneId, (data) => { try { entry.handle.write(data, 'o'); } catch { /* stopped meanwhile */ } }) : undefined;
  if (!tap) { // no stream to record: undo the store entry the start made, so failed calls cannot accumulate entries
    try { dispatchStopPtyRecording({ recordingId: out.recordingId }, store); } catch { /* already stopped */ }
    store.forget(out.recordingId);
    return { exitCode: 1, message: 'els record: the pane has no live PTY stream' };
  }
  const map = recordings.get(core) ?? new Map<string, LiveRecording>();
  const ownerSeat = loadJournal(elsJournalPath(stateRoot)).panes.find(p => p.id === paneId)?.ownerSeat;
  const workspace = core.workspaceOf(paneId)?.name;
  map.set(paneId, { recordingId: out.recordingId, paneId, refs: new Set([ref, paneId]), ...(ownerSeat ? { ownerSeat } : {}), ...(workspace ? { workspace } : {}), dispose: () => tap.dispose() });
  recordings.set(core, map);
  return { exitCode: 0, message: JSON.stringify({ recordingId: out.recordingId, pane: paneId }) };
}

/** `els record` stop (also the side shell's `record stop`): end the recording and keep the .cast (`clean` = the side shell's
 *  secret redaction before it is written). */
function stopPaneRecording(core: ElsCore, stateRoot: string, live: LiveRecording, clean: (cast: string) => string = (cast) => cast): ElsResult {
  const store = getRecordingStore();
  live.dispose();
  recordings.get(core)?.delete(live.paneId);
  const out = dispatchStopPtyRecording({ recordingId: live.recordingId }, store);
  store.forget(live.recordingId); // the .cast is in `out`; a finished recording must not stay in the store
  if (out.asciicast === undefined) return { exitCode: 1, message: `els record: no asciicast for ${live.recordingId}` };
  return { exitCode: 0, message: JSON.stringify({ recordingId: live.recordingId, path: writeArtifact(stateRoot, 'record', live.paneId, 'cast', clean(out.asciicast)) }) };
}

/** `els snapshot` (also the side shell's `snapshot`): the pane's screen as one SVG (latest overwrites). */
async function snapshotPane(core: ElsCore, stateRoot: string, paneId: string): Promise<ElsResult> {
  // The owner's own render feeds the classic engine (captureImage = the call dispatchScreenshot makes once it has ANSI).
  const frame = await core.frame(paneId);
  if (frame.exitCode !== 0) return { exitCode: 1, message: `els snapshot: ${frame.message}` };
  try {
    const { captureImage } = require('../capture/engine.js') as typeof import('../capture/engine.js');
    const shot = await captureImage({ target: { kind: 'pane', paneId }, format: 'svg', dims: core.paneSize(paneId), source: () => frame.message }, {});
    return { exitCode: 0, message: JSON.stringify({ path: writeArtifact(stateRoot, 'snapshot', paneId, 'svg', shot.body, true) }) };
  } catch (error) {
    return { exitCode: 1, message: `els snapshot: ${error instanceof Error ? error.message : String(error)}` };
  }
}

/** Artifacts live under the state root, owner-only; the file name is built from sanitized parts + random bytes, never from request text; a snapshot keeps one file per pane (latest overwrites, so calls cannot grow the directory). */
function writeArtifact(stateRoot: string, kind: string, paneId: string, ext: string, body: string | Buffer, latestOnly = false): string {
  const dir = join(stateRoot, 'artifacts');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const path = join(dir, `${kind}-${paneId.replace(/[^A-Za-z0-9_-]/g, '_')}${latestOnly ? '' : `-${randomBytes(4).toString('hex')}`}.${ext}`);
  writeFileSync(path, body, { mode: 0o600 });
  // `mode` only applies to a NEW file/dir: an older file (snapshot overwrites one) or a wider artifacts dir keeps its permissions, so tighten both (best effort).
  try { chmodSync(path, 0o600); } catch { /* the write itself succeeded */ }
  try { chmodSync(dir, 0o700); } catch { /* not ours to change */ }
  return path;
}

/** The `ps` the server was started with (tests inject a fixed table); absent = the real process table. */
const psOf = new WeakMap<ElsCore, () => Promise<string>>();

/** ELS-OP-PROSE-INPUT-HOLD: does the pane run an agent (eln/codex/claude/grok) in its foreground right now? A fresh
 *  `ps` decides, never the cached listing; an unknown pid, a failed `ps` or any other foreground answers no. */
async function agentForeground(core: ElsCore, pane: string): Promise<boolean> {
  const pid = core.shellPids().find(row => row.pane === pane)?.pid;
  if (!pid) return false;
  let text = '';
  try { text = await (psOf.get(core) ?? psSnapshot)(); } catch { return false; }
  const kind = text ? foregroundOf(pid, parsePs(text))?.kind : undefined;
  return kind === 'eln' || kind === 'codex' || kind === 'claude' || kind === 'grok';
}

/**
 * ELS-OP-PROSE-INPUT-HOLD: a plain-language line the HQ coordinator typed into another seat's tab is also posted to that
 * seat's mailbox (kind info, «[typed into your tab]» + the text), so the instruction survives a lost screen. The audit
 * ledger gets one row with the mail id or the reason it was not posted — the text only as its length and sha256.
 */
function typedMailCopy(stateRoot: string, elsDir: string, callerSeat: string | undefined, pane: string, text: string): void {
  const journal = loadJournal(elsJournalPath(stateRoot));
  const from = callerSeat && callerSeat !== 'unknown' ? callerSeat : journal.hqCoordinatorSeat || 'OP';
  const to = journal.panes.find(p => p.id === pane)?.ownerSeat;
  const row = { principal: 'hq-typed-mail', kind: 'cli', seat: from, pane, action: 'input', chars: text.length, sha256: createHash('sha256').update(text).digest('hex'), at: Date.now() };
  if (!to || to === 'unknown' || to === from) { controlAudit(elsDir, { ...row, result: 'mail-skipped', reason: to === from ? 'target pane is the caller seat' : 'target pane has no seat' }); return; }
  try {
    const store = openMsgStore(join(stateRoot, 'msg', 'messages.db'));
    try {
      const posted = store.post({ from, to, kind: 'info', intent: 'info', body: `[typed into your tab] ${text}` });
      controlAudit(elsDir, { ...row, to, result: 'mail-posted', mailId: posted.id });
    } finally { store.close(); }
  } catch (error) {
    controlAudit(elsDir, { ...row, to, result: 'mail-failed', reason: error instanceof Error ? error.message : String(error) });
  }
}

/**
 * OP-HANDLES-L2 — the coordinator grant for a caller seat on one request, read from the live journal and the declared
 * federation (seat registry ⊕ federation.yaml, cached 30 s). Undefined = the ordinary own-pane rules decide.
 */
function coordinatorGrantForSeat(core: ElsCore, stateRoot: string, seat: string | undefined, callerPane: string | undefined, request: ElsRequest): CoordinatorGrant | undefined {
  try {
    const journal = loadJournal(elsJournalPath(stateRoot));
    const fed = journal as unknown as FederationJournal;
    const authority = coordinatorAuthority(seat, callerPane, fed, declaredHqCoordinator());
    if (!authority) return undefined;
    return coordinatorGrant(authority, request as { op: string }, fed, declaredFederationSeats(), ref => core.paneExists(ref) || undefined);
  } catch { return undefined; }
}

/** DEMO-FANOUT-LIVE-OP-SEAT: a worker child's folder — the requested one, unless that is a seat's folder (then a fresh
 *  folder under this els state: `<els>/workers/<id>`). The seat test is the seat boot's own (detectSeat), with no env. */
export function workerChildCwd(stateRoot: string, requested: string): string {
  const { detectSeat } = require('../seat/seat-boot-preamble.js') as typeof import('../seat/seat-boot-preamble.js');
  if (!detectSeat(requested, {} as NodeJS.ProcessEnv)) return requested;
  const dir = join(dirname(elsSocketPath(stateRoot)), 'workers', `w${Date.now().toString(36)}${randomBytes(3).toString('hex')}`);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

function declaredHqCoordinator(): string | undefined {
  try { return loadFederationLadder().hq; } catch { return undefined; }
}

/** ELS-CHANNEL §1-2: the sender of a channel message, from the authenticated connection only — a pane role (token ⊕
 *  ancestry), a verified tool-door peer, or the same-uid operator outside any pane (a person's terminal). */
async function channelCaller(core: ElsCore, stateRoot: string, toolDoor: boolean, paneSeat: string | undefined, callerPane: string | undefined, firstSeat: (() => Promise<PeerSeat | undefined>) | undefined): Promise<ChannelCaller> {
  const peer = toolDoor && paneSeat === undefined ? await firstSeat?.() : undefined;
  const seat = paneSeat ?? peer?.seat;
  const pane = callerPane ?? peer?.pane;
  if (!toolDoor && paneSeat === undefined) return { role: 'operator', human: true };
  if (isOpFaceSeat(seat)) return { role: 'op', seat, ...(pane ? { pane } : {}) };
  const journal = loadJournal(elsJournalPath(stateRoot));
  const id = pane ? core.paneExists(pane) : undefined;
  const wsId = id ? journal.tabs.find(t => t.id === journal.panes.find(p => p.id === id)?.tabId)?.workspaceId : undefined;
  const ws = wsId ? journal.workspaces.find(w => w.id === wsId) : undefined;
  return { role: 'hand', ...(id ? { pane: id } : {}), ...(seat && seat !== 'unknown' ? { seat } : {}), workspaces: ws ? [ws.id, ws.name] : [] };
}

async function dispatch(core: ElsCore, request: ElsRequest, parent: SpawnParent | undefined, stateRoot: string, uid: number | undefined, pid: number | undefined, seatLookup: SeatLookup, baseline: ProcessIdentity | undefined, firstSeat: (() => Promise<PeerSeat | undefined>) | undefined, sendAuditDir: string, toolDoor: boolean, toolDo = false, paneSeat?: string, callerPane?: string, auditDenial?: (request: ElsRequest, reason: string) => void, claimedPid?: number, actorCurrent?: () => boolean, actorSeat?: string, reauthorize?: (request: ElsRequest) => { readonly allow: boolean; readonly reason?: string }): Promise<ElsResult> {
  // JUD #39484 ② — a tool-door actor is re-verified on EVERY message, never once per connection.
  if (toolDoor && actorCurrent && !actorCurrent()) {
    return { exitCode: 1, message: 'els: denied — actor binding is stale' };
  }
  // Coordinator is a global OP action, not a workspace-owned operation; tool callers
  // still go through the tool door below and are denied.
  // ELS-OP-CLOSE-TAB (대표 11-24): closing a seat's tab is the same kind of global OP action — the guard has already
  // judged it (server-auth: coordinator closes a non-OP tab · the OP tab itself needs a person).
  const opCoordinator = (request.op === 'coordinator' || request.op === 'hq-coordinator' || request.op === 'close-tab')
    && (isOpFaceSeat(paneSeat) || isActingSeat(dirname(elsSocketPath(stateRoot)), paneSeat));
  const tabRenameAuthority = request.op === 'rename' && request.kind === 'tab' && (() => {
    const journal = loadJournal(elsJournalPath(stateRoot));
    const tab = journal.tabs.find(t => t.id === request.id);
    const ws = journal.workspaces.find(w => w.id === tab?.workspaceId);
    const seat = paneSeat ?? actorSeat;
    // ELS-TOOL-SHELL-PROOF: the tab's owning seat (every pane of the tab spawned for this seat) renames its
    // own workspace's tab from its tool shell too — the same principal the close-tab ownership check accepts.
    return !!seat && (isOpFaceSeat(seat) || (!!ws && ws.coordinatorSeat === seat) || (!!tab && tabOwnedBySeat(journal, tab.id, seat)));
  })();
  if ((paneSeat !== undefined && !opCoordinator && !tabRenameAuthority && !['ping', 'ls', 'new'].includes(request.op)) ||
      (toolDoor && !['ping', 'ls', 'new', 'do', 'input-line', 'interrupt'].includes(request.op))) {
    const seat = paneSeat !== undefined ? { seat: paneSeat } : await firstSeat?.();
    const journal = loadJournal(elsJournalPath(stateRoot));
    const ownPane = (ref: string): boolean => {
      const id = core.paneExists(ref);
      return !!id && (id === callerPane || (!!seat && seat.seat !== 'unknown' && journal.panes.some(p => p.id === id && p.ownerSeat === seat.seat)));
    };
    const ownTab = (ref: string): boolean => {
      const tab = journal.tabs.find(t => t.id === ref);
      const panes = tab && journal.panes.filter(p => p.tabId === tab.id);
      return !!seat && seat.seat !== 'unknown' && !!panes?.length && panes.every(p => p.ownerSeat === seat.seat);
    };
    const ownWorkspace = (ref: string): boolean => {
      const ws = journal.workspaces.find(w => w.id === ref || w.name === ref);
      const tabs = ws && journal.tabs.filter(t => t.workspaceId === ws.id);
      return !!tabs?.length && tabs.every(t => ownTab(t.id));
    };
    // Child views are virtual and normally ownerless. They do not grant authority: at
    // least one real owned pane must anchor the workspace, and no foreign or unowned
    // real pane, foreign virtual pane, or empty tab may be present.
    const ownChildWorkspace = (ref: string): boolean => {
      if (!seat || seat.seat === 'unknown') return false;
      const ws = journal.workspaces.find(w => w.id === ref || w.name === ref);
      const tabs = ws && journal.tabs.filter(t => t.workspaceId === ws.id);
      if (!tabs?.length) return false;
      let realOwned = false;
      const allowed = tabs.every(t => {
        const panes = journal.panes.filter(p => p.tabId === t.id);
        return panes.length > 0 && panes.every(p => {
          if (p.kind === 'harness-child') return p.ownerSeat === undefined || p.ownerSeat === seat.seat;
          if (p.ownerSeat !== seat.seat) return false;
          realOwned = true;
          return true;
        });
      });
      return allowed && realOwned;
    };
    const ownKind = (kind: string, ref: string): boolean => kind === 'pane' ? ownPane(ref)
      : kind === 'tab' ? ownTab(ref) : kind === 'workspace' ? ownWorkspace(ref) : false;
    let allowed = false;
    // OP-HANDLES-L2: the coordinator grant (journal ⊕ federation) covers typing / close / close-tab on federation seat panes.
    const coordinatorGranted = (): boolean => !!coordinatorGrantForSeat(core, stateRoot, seat?.seat, (seat as { pane?: string } | undefined)?.pane ?? callerPane, request);
    if (request.op === 'read' || request.op === 'tile-frame' || request.op === 'snapshot' || request.op === 'record' || request.op === 'status' || request.op === 'close' || request.op === 'build' || request.op === 'do' || request.op === 'input-line' || request.op === 'interrupt' || request.op === 'send' || request.op === 'send-verified' || request.op === 'input' || request.op === 'eln-attach') {
      const recording = request.op === 'record' && typeof request.pane === 'string' ? recordingFor(core, request.pane) : undefined;
      // COORD-RIGHTS (11-27): reads → every coordinator (`hqReadObserver`); typing → HQ only here (`hqObserver`), space
      // coordinators type through the in-scope grant below. The caller pane is the verified seat's pane when there is one.
      const observerPane = (seat as { pane?: string } | undefined)?.pane ?? callerPane;
      allowed = typeof request.pane === 'string' && (ownPane(request.pane)
        || ((request.op === 'read' || request.op === 'tile-frame' || request.op === 'status') && !!core.paneExists(request.pane) && hqReadObserver(seat?.seat, observerPane, journal))
        || (hqTypingRequest(request) && !!core.paneExists(request.pane) && hqObserver(seat?.seat, observerPane, journal)) || (request.op === 'record' &&
        ((!recording && request.pane === callerPane && callerPane !== undefined) || (!!recording &&
          (recording.paneId === callerPane || (!!seat && seat.seat !== 'unknown' && recording.ownerSeat === seat.seat))))));
      if (allowed && (request.op === 'read' || request.op === 'do' || request.op === 'input-line') && request.at) allowed = core.locate(request.at.ws, request.at.tab, request.pane) === core.paneExists(request.pane);
    } else if (request.op === 'child') {
      const tabs = childTabsOf.get(core);
      const ws = request.action === 'start' || request.action === 'tree' || request.action === 'summary'
        ? request.ws : request.id ? tabs?.workspaceOf(request.id) : undefined;
      const parentWs = request.action === 'start' && request.parent ? tabs?.workspaceOf(request.parent) : undefined;
      const workspaceId = (ref: string | undefined) => journal.workspaces.find(w => w.id === ref || w.name === ref)?.id;
      allowed = !!ws && ownChildWorkspace(ws) && (!request.parent || (!!parentWs && !!workspaceId(ws) && workspaceId(ws) === workspaceId(parentWs)));
    } else if (request.op === 'rename' || request.op === 'reorder') {
      const scoped = seat && request.op === 'reorder' ? coordinatorTabScope({ kind: 'hand', pane: callerPane ?? '', seat: seat.seat, workspaces: [] }, request, journal) : undefined;
      allowed = scoped ? scoped.allow : (request.op === 'rename' && request.kind === 'tab' ? tabRenameAuthority : ownKind(request.kind, request.id)) && (request.op !== 'reorder' || request.before === undefined || request.before === '' || request.before === 'end' || ownKind(request.kind, request.before));
    } else if (request.op === 'overlay') {
      // ELS-ZAXIS act-view (#40244 §2-3): look is open to every pane; OP acts on every space; any other pane acts only on
      // its own pane's workspace (open names it in `ws`; other acts resolve the layer's owner workspace).
      const ws = overlaysOf.get(core)?.workspaceOfRequest(request);
      const callerWs = callerPane ? journal.tabs.find(t => t.id === journal.panes.find(p => p.id === core.paneExists(callerPane))?.tabId)?.workspaceId : undefined;
      const wsId = ws ? journal.workspaces.find(w => w.id === ws || w.name === ws)?.id : undefined;
      allowed = request.action === 'list' || isOpFaceSeat(seat?.seat) || (!!wsId && (wsId === callerWs || ownWorkspace(wsId)))
        || hostPaneMayAct(journal.panes, core.paneExists(callerPane ?? '') ?? '', overlaysOf.get(core)?.stack(), request);   // ELS-ELEMENT-HOST
    } else if (request.op === 'channel') {
      // ELS-CHANNEL §3-3: the hub judges the channel scope with the caller identity built below (never request fields).
      allowed = true;
    } else if (request.op === 'eln-input') {
      // ELN-INPUT-API: a pane reaches its own input line, a side shell its own eln tab's; OP every tab.
      const own = callerPane ? core.paneExists(callerPane) : undefined;
      const target = elnInputTarget(core, request, callerPane);
      allowed = isOpFaceSeat(seat?.seat) || (!!target && (target === own || pairOfPane(core, own) === target));
    } else if (request.op === 'side-shell') {
      // ELS-SIDE-SHELL-PTY-LOOP: the person's side shell is driven by an eln tab (its pane runs eln right now) or the OP seat;
      // any other pane (codex · claude · a hand's shell) may not type into it.
      const own = callerPane ? core.paneExists(callerPane) : (seat as { pane?: string } | undefined)?.pane;
      allowed = isOpFaceSeat(seat?.seat) || (!!own && sideShellCallerRunsEln(core, own));
    } else if (request.op === 'capsule') {
      allowed = isOpFaceSeat(seat?.seat) || request.action === 'list' || (typeof request.pane === 'string' && ownPane(request.pane));
    } else if (request.op === 'cli-worker') {
      // The seat that opened the CLI worker (its registry owner) drives it; OP drives every one.
      allowed = isOpFaceSeat(seat?.seat) || (!!seat && seat.seat !== 'unknown' && typeof request.pane === 'string' && cliWorkersOf.get(core)?.owner(request.pane) === seat.seat);
    } else if (request.op === 'close-workspace') allowed = ownWorkspace(request.ws);
    else if (request.op === 'close-tab') allowed = ownTab(request.tab);
    // COORD-RIGHTS (11-27): reads (every coordinator, every pane) and interrupt (in scope) go through the same grant.
    if (!allowed && (request.op === 'close' || request.op === 'close-tab' || request.op === 'do' || request.op === 'input-line' || request.op === 'send' || request.op === 'send-verified' || request.op === 'input'
      || request.op === 'interrupt' || request.op === 'read' || request.op === 'tile-frame' || request.op === 'status' || request.op === 'snapshot')) allowed = coordinatorGranted();
    if (!allowed) {
      if (request.op === 'do' || request.op === 'coordinator') auditDenial?.(request, 'target is not owned by caller seat');
      return { exitCode: 1, message: `els: ${request.op} denied — target is not owned by caller seat${request.op === 'record' && typeof request.pane === 'string' ? ` (${JSON.stringify(request.pane)})` : ''}` };
    }
  }
  switch (request.op) {
    case 'build': {
      if (typeof request.pane !== 'string' || typeof request.sha !== 'string') return { exitCode: 2, message: 'els build: pane and sha required' };
      const reported = core.reportBuild(request.pane, request.sha, request.version, request.stamp);
      // ELS-BATON-AUTO-ON-RESTART: a TUI booting in the OP seat pane reports its build — that is the new OP registering.
      if (reported.exitCode === 0 && pid !== undefined && callerPane === request.pane
        && isOpFaceSeat(loadJournal(elsJournalPath(stateRoot)).panes.find(p => p.id === request.pane)?.ownerSeat))
        noteOpRegistration(dirname(elsSocketPath(stateRoot)), stateRoot, pid, `new OP pane ${request.pane} registered (pid ${pid})`);
      return reported;
    }
    case 'ping': return { exitCode: 0, message: `els server pid ${process.pid}` };
    case 'hq-coordinator': return typeof request.seat === 'string' && request.seat.trim()
      ? core.setHqCoordinator(request.seat)
      : { exitCode: 2, message: 'els hq coordinator: seat required' };
    case 'coordinator': return typeof request.ws === 'string' && request.ws.trim()
      ? request.seat === undefined ? core.setCoordinator(request.ws, pid) : core.setSpaceCoordinator(request.ws, request.seat)
      : { exitCode: 2, message: 'els ws coordinator: workspace required' };
    case 'rename': return typeof request.kind === 'string' && typeof request.id === 'string' && typeof request.name === 'string'
      ? core.rename({ kind: request.kind, id: request.id, name: request.name })
      : { exitCode: 2, message: 'els rename: kind, id and name are required' };
    case 'ls': {
      if (request.people) return { exitCode: 0, message: JSON.stringify({ peopleAt: peopleAt(core) }) };
      const listed = core.list();
      if (listed.exitCode !== 0) return listed;
      const side = readCeoSideAlert(stateRoot);
      // PR2: the side shells' missions (the panel head line) and their open approval cards (the els y/n) ride the listing the
      // attach view already refreshes — no new poll.
      const missions = sideMissionSummaries(core);
      const completed = sideMissionSummaries(core, true);
      const asks = openSideAsks(core, stateRoot);
      const capsuleRows = capsulesOf.get(core)?.sidebarRows() ?? [];
      // ELS-SIDEBAR-INCREMENTAL: the listing body's rev (sha256 of the pre-`serverBuild` JSON) — `serverBuild` is the caller's
      // staleness signal, not listing content, so it stays outside the rev. A poller that passes `sinceRev` and matches skips the body.
      const listingRev = createHash('sha256').update(listed.message).update(refreshShaByServer.get(core) ?? '').digest('hex').slice(0, 16);
      if (request.sinceRev !== undefined && request.sinceRev === listingRev) {
        return { exitCode: 0, message: JSON.stringify({ unchanged: true, rev: listingRev }) };
      }
      // ELS-STALE-CLIENT: the server's own build rides every listing, so a client started before an update can see it is older.
      if (side.kind === 'absent' && !missions && !completed && !asks && capsuleRows.length === 0) {
        return { ...listed, message: withRev(withServerBuild(listed.message, core), listingRev) };
      }
      const payload = JSON.parse(withServerBuild(listed.message, core)) as Record<string, unknown>;
      if (side.kind !== 'absent') payload.ceoSide = side.kind === 'ok' ? { pendingRed: side.pendingRed } : { error: 'unavailable' };
      if (capsuleRows.length > 0) payload.capsules = capsuleRows;
      if (missions) payload.sideMissions = missions;
      if (completed) payload.completedSideMissions = completed;
      if (asks) payload.sideAsks = asks;
      return { ...listed, message: withRev(JSON.stringify(payload), listingRev) };
    }
    case 'grep': return core.grep(request.pattern);
    case 'channel': {
      const hub = channelsOf.get(core);
      if (!hub) return { exitCode: 1, message: 'els channel: no channel hub on this server' };
      const { op: _op, ...channelRequest } = request;
      return hub.apply(channelRequest, await channelCaller(core, stateRoot, toolDoor, paneSeat, callerPane, firstSeat));
    }
    case 'eln-attach': {
      const result = await serveElnAttach(elnAttachDeps(core, dirname(elsJournalPath(stateRoot))), request);
      return { exitCode: result.ok ? 0 : 1, message: JSON.stringify(result) };
    }
    case 'side-shell': {
      let policy: SideShellPolicy;
      try { policy = loadSideShellPolicy(); }
      catch (error) { return { exitCode: 1, message: JSON.stringify({ ok: false, message: `side shell off — ${error instanceof Error ? error.message : String(error)}` }) }; }
      // A person (the els owner view, a CLI) has no caller pane; an eln tab is its verified pane (the gate above checked it).
      const pane = callerPane ? core.paneExists(callerPane) : toolDoor ? (await firstSeat?.())?.pane : undefined;
      const cwd = pane ? listedRows(core).find((row) => row.pane === pane)?.cwd : undefined;
      // Whose shell (ELN-INPUT-API §4): an eln tab drives its own; a person names a tab (`pane`) — an eln tab's own shell, else
      // the shared one.
      const named = typeof request.pane === 'string' && request.pane ? core.paneExists(request.pane) : undefined;
      const namedCwd = named ? listedRows(core).find((row) => row.pane === named)?.cwd : undefined;
      const caller: SideShellCaller = pane ? { human: false, pane, pair: pane, ...(cwd ? { cwd } : {}) }
        : { human: true, ...(named && core.foregroundKind(named) === 'eln' ? { pair: named } : {}), ...(namedCwd ? { cwd: namedCwd } : {}) };
      // Typing into the shell is the eln tab's (a person types in the panel itself): a caller with no pane — a CLI, a daemon —
      // may look (status · read · wait) and capture, never type.
      // PR2: the mission workbench (mission · need · secret · record · script save) is the eln tab's too; a person may list scripts.
      if (caller.human && (request.action === 'run' || request.action === 'cwd' || request.action === 'stop' || (request.action === 'ensure' && !named)
        || request.action === 'mission' || request.action === 'need' || request.action === 'secret' || request.action === 'record' || (request.action === 'script' && request.sub !== 'list')))
        return { exitCode: 1, message: JSON.stringify({ ok: false, message: 'side shell: only an eln tab types into it (the person types in the panel)' }) };
      return serveSideShell(sideShellPorts(core, stateRoot, policy, uid), sideShellStateOf(core), request, caller);
    }
    case 'eln-input': {
      const target = elnInputTarget(core, request, callerPane);
      if (!target) return { exitCode: 1, message: JSON.stringify({ ok: false, code: 'no-target', message: 'name the eln tab (--to <pane>) — this shell is not paired with one' }) };
      const answer = await forwardElnInput(elnInputPorts(core, stateRoot), target, request);
      return { exitCode: answer.ok ? 0 : 1, message: JSON.stringify(answer) };
    }
    case 'overlay': {
      const registry = overlaysOf.get(core);
      if (!registry) return { exitCode: 1, message: 'els overlay: no overlay registry on this server' };
      const { op: _op, ...overlayRequest } = request;
      return registry.apply(overlayRequest);
    }
    case 'new': {
      const callerWorkspace = request.showPopup === true && request.ws === POPUP_WS && callerPane ? core.workspaceOf(callerPane) : undefined;
      const scopedRequest = callerWorkspace ? { ...request, ws: callerWorkspace.name } : request;
      if (toolDoor) {
        // A human owner credential or a label-only registration is not a tool seat.
        if (!(await firstSeat?.())) return { exitCode: 1, message: 'els new: denied — verified tool seat required' };
        // The socket is reachable directly, so the client-side ElsControl door alone
        // cannot enforce tool grants. No pane or tab exists yet: only a rule broad
        // enough to match an empty pane/tab can authorize this request.
        const journal = loadJournal(elsJournalPath(stateRoot));
        const lookup = journalControl(journal);
        const workspace = lookup.resolve.workspace(scopedRequest.ws) ?? scopedRequest.ws;
        const rules = pinAllowList(dirname(elsSocketPath(stateRoot)), lookup.resolve);
        const toolSeat = await firstSeat?.();
        if (!authorize(rules, { id: 'eln:tool', kind: 'eln' }, { workspace, pane: '', shell: false }, 'new')
          && !coordinatorGrantForSeat(core, stateRoot, toolSeat?.seat, toolSeat?.pane, scopedRequest)) {
          return { exitCode: 1, message: 'els new: denied — no tool rule grants new for this workspace' };
        }
      }
      // Only a server-authenticated role or an independently verified local peer can own a pane.
      const peer = uid !== undefined && pid !== undefined && firstSeat ? await firstSeat() : undefined;
      // An unassigned pane credential must not override a verified peer with the sentinel
      // "unknown". Refuse rather than silently assigning a possibly conflicting identity.
      // ELS-OP-AUTOREG-TRACK: a pane opened before its seat was known holds a hand credential with seat 'unknown'. When the
      // verified peer behind that same pane is the registered OP runtime, the pane is the OP pane: spawn as OP.
      if (peer && isOpFaceSeat(peer.seat) && parent?.kind === 'hand' && parent.seat === 'unknown' && (!callerPane || !peer.pane || peer.pane === callerPane)) parent = { kind: 'op' };
      if (peer && parent?.kind === 'hand' && parent.seat === 'unknown') {
        return { exitCode: 1, message: 'els new: pane credential has unknown seat; resolve seat before creating a pane' };
      }
      const ownerSeat = parent ? (parent.kind === 'op' ? 'OP' : parent.seat) : peer?.seat;
      const scopedSeat = parent?.kind === 'hand' ? parent.seat : !parent ? peer?.seat : undefined;
      if (scopedSeat) {
        const scoped = coordinatorTabScope({ kind: 'hand', seat: scopedSeat, workspaces: [], pane: callerPane ?? peer?.pane ?? '' }, scopedRequest, loadJournal(elsJournalPath(stateRoot)));
        if (scoped && !scoped.allow) return { exitCode: 1, message: scoped.reason };
      }
      // An OP-owned worker remains owned by OP without inheriting an OP pane credential.
      const spawnParent = toolDoor && isOpFaceSeat(ownerSeat) ? undefined : parent;
      // Check and spawn synchronously in the single owner, after all asynchronous authorization.
      // Parallel seat-open clients cannot both observe an empty list and create duplicates.
      if (request.uniqueSeat !== undefined) {
        const existing = checkUniqueSeat(core, request.uniqueSeat, request.cwd);
        if (existing) return existing;
      }
      const currentVerdict = reauthorize?.(request);
      if (currentVerdict && !currentVerdict.allow) return { exitCode: 1, message: currentVerdict.reason ?? 'els: new denied' };
      // DEMO-FANOUT-LIVE-OP-SEAT: a pane an agent opens through the tool door is that caller pane's worker child — the
      // verified caller pane (its server-minted credential), never a pane named in the request. A seat tab is never a child.
      const childOf = toolDoor && request.uniqueSeat === undefined && callerPane ? core.paneExists(callerPane) : undefined;
      // A worker child opened from a seat's folder would read that folder as its own seat (boot card, seat loop, «from»
      // of its mail — mail to the parent then folds as self-mail). It works in its own folder under this els instead.
      const workdir = request.workdir;
      if (workdir !== undefined) {
        if (!workdir?.body || workdir.stateRoot !== stateRoot || request.cwd !== (workdir.body.worktree ?? workdir.body.scratchDir)) {
          return { exitCode: 2, message: 'els new: workdir contract refused: body, state root and cwd must match' };
        }
        const verdict = validateElanWorkdirContract(workdir, {
          scope: workdir.body.worktree ? 'body' : 'plain', policy: loadElanWorkdirPolicy(),
        });
        if (!verdict.ok) return { exitCode: 2, message: elanWorkdirRefusalLine(verdict) };
      }
      const cwd = childOf && !workdir ? workerChildCwd(stateRoot, request.cwd) : request.cwd;
      if (request.cli !== undefined) {
        const openCli = cliWorkersOf.get(core)?.open;
        if (request.cli !== 'codex' && request.cli !== 'claude') return { exitCode: 2, message: 'els new: cli must be codex or claude' };
        if (request.showPopup === true || request.uniqueSeat !== undefined || (Array.isArray(request.command) && request.command.length > 0)) {
          return { exitCode: 2, message: 'els new: a CLI worker takes no command, seat or popup' };
        }
        if (!openCli) return { exitCode: 1, message: 'els new: this server has no CLI worker door' };
        return openCli({ engine: request.cli, ws: request.ws, cwd, title: request.title ?? request.cli, owner: ownerSeat ?? 'operator' });
      }
      if (request.showPopup === true && request.ws !== POPUP_WS) return { exitCode: 2, message: 'Invalid popup terminal workspace.' };
      const made = core.newPane({ ws: request.ws, cwd, command: request.command, ...(workdir ? { contractEnv: workdir.env } : {}), ...(request.title ? { title: request.title } : {}), ...(spawnParent ? { parent: spawnParent } : {}), ...(ownerSeat ? { ownerSeat } : {}), ...(request.uniqueSeat ? { seatIdentity: request.uniqueSeat } : {}), ...(childOf ? { parentPane: childOf } : {}) });
      return request.showPopup === true ? showPopup(core, made) : made;
    }
    case 'read': {
      // An address (ws/tab/pane) must name exactly that pane; a bare ref keeps the stage-1 lookup.
      // ELS-DUMP: `ansi` = the coloured frame the attach draws (read-only, never writes the journal) — `els dump` keeps it as .ans/.svg.
      if (!request.at) return core.readScreen(request.pane, request.ansi);
      const paneId = core.locate(request.at.ws, request.at.tab, request.pane);
      if (!paneId) return { exitCode: 1, message: `els read: unknown pane ${request.at.ws}/${request.at.tab}/${request.pane}` };
      return core.readScreen(paneId, request.ansi);
    }
    case 'send': {
      const cap = capsulesOf.get(core);
      if (cap?.isSpectatorPane(request.pane)) {
        const steered = await cap.steer(request.pane, request.text, callerPane ?? 'send');
        const ws = core.workspaceOf(request.pane);
        appendSendAudit(sendAuditDir, { op: 'send', pane: request.pane, text: request.text, exitCode: steered.exitCode, socketAudit: { peerPid: pid, claimedPid }, ...(ws ? { workspace: ws.name } : {}) });
        return steered;
      }
      // #90792 P0 ④ — every send that reaches the owner over its socket leaves one audit line in the door's
      // ledger (the door already audits its own requests; this is the socket path). Same line shape, and the
      // text only as its length and its sha256 — never the raw text.
      const done = await core.send(request.pane, request.text);
      const ws = core.workspaceOf(request.pane);
      appendSendAudit(sendAuditDir, { op: 'send', pane: request.pane, text: request.text, exitCode: done.exitCode, socketAudit: { peerPid: pid, claimedPid }, ...(ws ? { workspace: ws.name } : {}) });
      return done;
    }
    case 'status': return core.status(request.pane);
    case 'send-verified': {
      const done = await core.sendVerified(request.pane, request.text, request.requireEmpty === true);
      const ws = core.workspaceOf(request.pane);
      appendSendAudit(sendAuditDir, { op: 'send', pane: request.pane, text: request.text, exitCode: done.exitCode, socketAudit: { peerPid: pid, claimedPid }, ...(ws ? { workspace: ws.name } : {}) });
      return done;
    }
    case 'input': {
      // One-shot run/send-keys are machine input. The authenticated attach stream is the person key path.
      if (request.pane === undefined) return { exitCode: 2, message: 'els input: a pane is required' };
      const done = await core.machineInput(request.pane, request.bytes);
      // #90792 P0 ④ — send-keys/run are the send family too: one audit line per execution.
      const ws = core.workspaceOf(request.pane);
      appendSendAudit(sendAuditDir, { op: 'input', pane: request.pane, text: request.bytes, exitCode: done.exitCode, socketAudit: { peerPid: pid, claimedPid }, ...(ws ? { workspace: ws.name } : {}) });
      return done;
    }
    case 'move-tab': return core.moveTab(request.tab, request.ws);
    case 'reorder': return core.reorder({ kind: request.kind, id: request.id, ...(request.before === undefined ? {} : { before: request.before }) });
    case 'close': return request.duplicate ? core.closeDuplicate(request.pane, request.duplicate) : core.close(request.pane);
    case 'close-workspace': return core.closeWorkspace(request.ws);
    case 'close-tab': return core.closeTab(request.tab);
    case 'do': {
      if (typeof request.text !== 'string' || typeof request.from !== 'string') return { exitCode: 2, message: 'els do: text and from are required' };
      if (toolDoor) return dispatch(core, { ...request, op: 'input-line' }, parent, stateRoot, uid, pid, seatLookup, baseline, firstSeat, sendAuditDir, true, true, undefined, callerPane);
      if (!request.at) return core.do(request.pane, request.text, request.from);
      const paneId = core.locate(request.at.ws, request.at.tab, request.pane);
      return paneId ? core.do(paneId, request.text, request.from) : { exitCode: 1, message: `els do: unknown pane ${request.at.ws}/${request.at.tab}/${request.pane}` };
    }
    case 'tile-frame': {
      const paneId = core.paneExists(request.pane);
      if (!paneId) return { exitCode: 1, message: `els tile: unknown pane ${request.pane}` };
      return core.tileFrame(paneId);
    }
    case 'snapshot': {
      const paneId = core.paneExists(request.pane);
      if (!paneId) return { exitCode: 1, message: `els snapshot: unknown pane ${request.pane}` };
      return snapshotPane(core, stateRoot, paneId);
    }
    case 'record': {
      // Stop path first: a recording is found by id/ref even when its pane was closed meanwhile (see `recordings`).
      // A pane that still resolves wins; the start-time ref only names a recording once its pane is gone (a reused name cannot hijack it).
      const resolved = core.paneExists(request.pane);
      const known = recordingFor(core, request.pane);
      const paneId = resolved ?? known?.paneId;
      if (!paneId) return { exitCode: 1, message: `els record: unknown pane ${request.pane}` };
      const live = known ?? recordings.get(core)?.get(paneId);
      return live ? stopPaneRecording(core, stateRoot, live) : startPaneRecording(core, stateRoot, paneId, request.pane);   // second call stops
    }
    case 'interrupt':
    case 'input-line': {
      const interrupt = request.op === 'interrupt';
      const at = request.op === 'input-line' ? request.at : undefined;
      const from = request.op === 'input-line' ? request.from : 'ElsControl interrupt';
      // Interrupt is a server-selected fixed byte, never client-supplied shell text.
      // Audit the byte actually sent, rather than a descriptive label.
      const text = request.op === 'input-line' ? request.text : '\x1b';
      const validAt = at === undefined || (at !== null && typeof at === 'object' && typeof at.ws === 'string' && typeof at.tab === 'string');
      const valid = typeof request.pane === 'string' && typeof text === 'string' && typeof from === 'string' && validAt;
      const lookup = journalControl(loadJournal(elsJournalPath(stateRoot)));
      const ref = valid ? (at ? core.locate(at.ws, at.tab, request.pane) : request.pane) : undefined;
      const target = ref ? await lookup.lookupWithTab(ref) : undefined;
      let seat: PeerSeat | undefined;
      try { seat = uid === undefined ? undefined : firstSeat ? await firstSeat() : await seatLookup(pid, baseline); } catch { seat = undefined; }
      // ELS-OP-CROSS-SPACE-SEND: the HQ observer may type a line into any pane; interrupt (Escape) stays owner-only.
      // OP-HANDLES-L2: a space coordinator types into federation seat panes of its own spaces the same way.
      const hqTyping = (who: PeerSeat | undefined): boolean => !interrupt && !!who && (hqObserver(who.seat, who.pane, loadJournal(elsJournalPath(stateRoot)))
        || (typeof request.pane === 'string' && !!coordinatorGrantForSeat(core, stateRoot, who.seat, who.pane, { op: 'input-line', pane: request.pane, text: '', from: '' } as ElsRequest)));
      const hq = hqTyping(seat);
      const elsDir = dirname(elsSocketPath(stateRoot));
      // ELS-OP-PROSE-INPUT-HOLD: the HQ coordinator hands a task to a seat's tab in plain words. A line the safe-shell
      // list would hold (prose) keeps only the danger table — a destructive line is still held — and only while the pane
      // runs an agent right now (fresh process probe, never the listing): prose never reaches a bare shell. Everyone
      // else, and the HQ caller on a shell pane, keeps the tool's safe-shell policy.
      const hqProse = hq && toolDoor && valid && !!target && typeof text === 'string' && classifyShell(text).dangerous
        && await agentForeground(core, target.pane);
      const door = createControl({ stateDir: elsDir, resolve: lookup.resolve, inputUsesDoPolicy: toolDoor && !interrupt && !hqProse,
        isActingOperator: principal => !!seat && uid !== undefined && principal.id === `local:${uid}`
          && principal.callerPane === seat.pane && principal.callerSeat === seat.seat && (hq || isActingSeat(elsDir, seat.seat)),
        guard: () => {
          if (!valid || !target) return 'invalid input request or unknown target';
          const owner = loadJournal(elsJournalPath(stateRoot)).panes.find(p => p.id === target.pane)?.ownerSeat;
          return toolDoor && (!seat || (!hq && (!owner || owner !== seat.seat))) ? 'target pane owner is unknown or differs from caller seat' : undefined;
        },
        execute: async (input) => {
          // Authorization may have gone stale while intent audit was written. Re-resolve immediately
          // before enqueue/write; any ambiguity or changed caller fails closed.
          let current: PeerSeat | undefined;
          try { current = uid === undefined ? undefined : await seatLookup(pid, baseline); } catch { /* deny */ }
          if (!seat || !current || !sameSeatGeneration(seat, current))
            return { exitCode: 1, message: 'els input: denied (caller pane changed)' };
          const validate = async (): Promise<boolean> => {
            try {
              // The normal CLI is one-shot: its verified process can exit after enqueueing.
              // Preserve that accepted human identity while still rechecking target and policy.
              // Tool input may instead pin a still-live registered runtime generation.
              const resolved = await seatLookup(pid, baseline);
              // Only an actually exited process may retain its enqueue-time identity;
              // a live process or ambiguous process check remains denied.
              let exited = false;
              if (!resolved && pid !== undefined) {
                try { process.kill(pid, 0); } catch (error) { exited = (error as NodeJS.ErrnoException).code === 'ESRCH'; }
              }
              // Re-resolve the verified pane shell generation, not the session leader,
              // against the current ledger and pane binding. Missing anchors fail closed.
              const anchor = current.anchor;
              const fresh = resolved ?? (exited && current.runtimeLive?.() ? current : exited && !toolDoor && anchor
                ? await seatLookup(anchor.pid, anchor) : undefined);
              const journal = loadJournal(elsJournalPath(stateRoot));
              const owner = journal.panes.find(p => p.id === input.target.pane)?.ownerSeat;
              const freshLookup = journalControl(journal);
              const currentTarget = await freshLookup.lookupWithTab(input.target.pane);
              if (!currentTarget || currentTarget.workspace !== input.target.workspace || currentTarget.tab !== input.target.tab) return false;
              const rules = pinAllowList(dirname(elsSocketPath(stateRoot)), freshLookup.resolve);
              // The server selects this route, never the caller-supplied display label.
              const hqFresh = hqTyping(fresh);
              // OP-HANDLES-L2: a coordinator grant is the rule for federation seat panes; other targets still need a tool rule.
              // DEMO-FANOUT-LIVE-OP-SEAT: the caller's own worker child — opened by this verified caller pane through the tool
              // door (server-set parentPane) and owned by the same seat — takes the caller's typed task like any owned pane.
              const ownWorker = toolDoor && !!callerPane && !!fresh && owner === fresh.seat
                && journal.panes.find(p => p.id === currentTarget.pane)?.parentPane === callerPane;
              const toolGrant = !toolDoor || authorize(rules, { id: 'eln:tool', kind: 'eln' }, currentTarget, 'do') || ownWorker
                || (!!fresh && !!coordinatorGrantForSeat(core, stateRoot, fresh.seat, fresh.pane, { op: 'input-line', pane: currentTarget.pane, text: '', from: '' } as ElsRequest));
              return !!fresh && sameSeatGeneration(seat, fresh) && (!toolDoor || owner === seat.seat || hqFresh)
                && (isOpFaceSeat(fresh.seat) || fresh.seat === 'RES-INFRA' || isActingSeat(elsDir, fresh.seat) || hqFresh)
                && toolGrant && !inputExplicitlyDenied(rules, input.principal, currentTarget)
                && (!hqProse || await agentForeground(core, currentTarget.pane));
            } catch { return false; }
          };
          if (interrupt) {
            if (!(await validate())) return { exitCode: 1, message: 'els input: authorization changed, not sent' };
            return core.machineInput(input.target.pane, '\x1b', true);
          }
          return toolDo
            ? core.do(input.target.pane, input.text ?? '', from, input.queueAudit, validate)
            : core.inputLine(input.target.pane, input.text ?? '', from, input.queueAudit, validate);
        } });
      const result = await door.run({ principal: { id: uid === undefined ? 'unauthenticated' : `local:${uid}`, kind: 'cli', ...(seat ? { callerPane: seat.pane, callerSeat: seat.seat } : {}) }, from: typeof from === 'string' ? from : '', action: 'input', target: target ?? { workspace: '', pane: '', shell: false }, text: typeof text === 'string' ? text : '', socketAudit: { peerPid: pid, claimedPid }, ...(interrupt ? { fixedKey: 'escape' as const } : {}) });
      if (result.ok && result.exitCode === 0 && hqProse && target && typeof text === 'string')
        typedMailCopy(stateRoot, elsDir, seat?.seat, target.pane, text);
      return result.ok ? { exitCode: result.exitCode, message: result.message, ...(result.queued !== undefined ? { queued: result.queued } : {}) } : { exitCode: 1, message: result.message };
    }
    case 'child': {
      const tabs = childTabsOf.get(core);
      const result = tabs ? dispatchChild(tabs, request) : { exitCode: 1, message: 'els child: not available' } as ElsResult;
      // #38610 REVIEW must ① — a recorded child lifecycle line is a real agent event: it also goes
      // to the outbound webhooks, fire-and-forget, after the local result is already in hand.
      if (tabs && result.exitCode === 0) emitChildWebhook(core, request);
      return result;
    }
    case 'cli-worker': {
      const door = cliWorkersOf.get(core);
      if (!door) return { exitCode: 1, message: 'els cli-worker: this server has no CLI worker door' };
      return door.drive(request, callerPane ?? paneSeat ?? actorSeat ?? 'operator');
    }
    case 'capsule': {
      const cap = capsulesOf.get(core);
      if (!cap) return { exitCode: 1, message: 'els capsule: not available' };
      const target = request.workerId ?? request.pane ?? '';
      switch (request.action) {
        case 'list': return { exitCode: 0, message: JSON.stringify({ capsules: cap.sidebarRows() }) };
        case 'open': return cap.openTab(target, request.ws ? { ws: request.ws } : undefined);
        case 'close': return cap.closeTab(target);
        case 'steer': return cap.steer(target, request.input ?? '', request.from ?? callerPane ?? paneSeat ?? actorSeat ?? 'operator');
        case 'promote': return cap.promote(target, request.ws ? { ws: request.ws } : undefined);
        case 'read': {
          const workerId = request.workerId ?? cap.isSpectatorPane(request.pane ?? '') ?? '';
          const text = workerId ? cap.renderView(workerId) : null;
          return text !== null ? { exitCode: 0, message: text } : { exitCode: 1, message: `els capsule: unknown worker ${target}` };
        }
        default: return { exitCode: 2, message: 'els capsule: unknown action' };
      }
    }
    default: return { exitCode: 2, message: 'els: unknown request' };
  }
}

// 출처: 내부 문서 `ELS-SIDETAB-SERVER` «attach» — 10 frames a second is smooth for typing and cheap: a frame is only
// sent when the rendered screen differs from the last one sent.
const ATTACH_POLL_MS = 100;
// 출처: orders/ELS-FIRST-RUN-UX-1119.md 6 «폴링은 목록 갱신에만» — with an output subscription the screen is never polled; a pane
// that ends without printing is still noticed this often (a liveness check only, no repaint).
const ATTACH_LIVENESS_MS = 1_000;
// 출처: 내부 문서 `ELS-SIDETAB-SERVER` «attach» — a client that does not read stops getting frames once this much is queued.
const ATTACH_MAX_QUEUED_BYTES = 1_048_576;
/** ELS-SCROLLBACK-REFLOW: names each attach's view of a pane (its own reflow anchor in the PTY). A holder outlives this
 *  server, so the name carries this server generation too — a restarted server never reuses an old view's address space. */
let attachViewSeq = 0;
const attachViewGeneration = `${process.pid.toString(36)}.${Date.now().toString(36)}`;

// 출처: serveConnection 의 «els: the server is stopping» 과 같은 어휘 — attach-client.ts 의 SERVER_AWAY 가 기다려 넘기는
// 서버 떠남 말(코드 1: attach-app 과 `els attach` 뷰 모두 이 end 를 재기동 대기로 탄다).
// 출처: a stopping server waits this long for an attach peer to take its end line and close; the line is a few dozen bytes
// on a local socket, so a healthy client has it in well under a millisecond.
const ATTACH_STOP_GRACE_MS = 1_000;
const SERVER_STOPPING_END = `${JSON.stringify({ type: 'end', exitCode: 1, message: 'the server is stopping' })}\n`;

/** D1a must-1(JUD-B #107693 · OP #107696): 이 서버의 살아 있는 attach 연결들 — close() 는 stopAll() «앞에» 이들을
 *  «the server is stopping» 으로 끝낸다. 홀더가 pane 을 살려 두는 정지에서 «pane exited» 를 보내면 클라가 자식이 죽은
 *  줄로 뷰를 끊으므로, 그 end 는 진짜 자식 종료만 뜻해야 한다. */
type LifecycleRequest = Extract<ElsRequest, { op: 'lifecycle' }>;
interface AttachState {
  lifecycle?: (request: LifecycleRequest, socket: Socket) => ElsResult;
  clientActivity?: () => void;
  readonly sockets: Set<Socket>;
  /** Only owner-authenticated full views opt into focus events. */
  readonly clientLayouts?: ReturnType<typeof createClientLayouts>;
  readonly focusViews?: Map<string, Set<Socket>>;
  readonly focusPending?: Map<string, { socket: Socket; resolve: (accepted: boolean) => void }>;
  readonly ptyBytes?: PtyByteStore;
  readonly loopViews?: ReturnType<typeof createLoopViewVisibility>;
  stopping: boolean;
}

/** A long-lived connection for one pane: frames out (only when the screen changed), `input`/`resize` lines in. The
 *  pane is never touched by the client closing — detach is the connection ending. */
function serveAttach(core: ElsCore, socket: Socket, request: Extract<ElsRequest, { op: 'attach' }>, lines: { onLine: (handler: (line: string) => void) => void }, attachState: AttachState, auditDir: string, judge?: (message: ElsRequest) => { readonly allow: boolean; readonly reason?: string }, humanApprovalKeys = false): void {
  if (socket.destroyed) return;
  if (attachState.stopping) { socket.end(SERVER_STOPPING_END); return; }
  const desktopController = `Desktop:${randomBytes(16).toString('hex')}`;
  const paneId = typeof request.pane === 'string' ? core.paneExists(request.pane) : undefined;
  if (!paneId) { socket.end(`${JSON.stringify({ type: 'end', exitCode: 1, message: `els attach: unknown pane ${String(request.pane)}` })}\n`); return; }
  setResizeLog(core, (line) => { try { appendFileSync(join(auditDir, 'pane-resize.jsonl'), line, { mode: 0o600 }); } catch { /* best effort */ } });
  if (request.cols !== undefined && request.rows !== undefined) {
    // ELS-OP-INPUT-FLICKER: attaching is activity — this view may own the size.
    // ELS-PER-CLIENT-FOCUS: ...but only as fresh as its PERSON is. A re-attach (server restart, reconnect) says how long
    // its person has been idle (`idleMs`) and does not take the size from a view whose person was active more recently;
    // a machine attach (no owner credential) never takes it from an attached view. The loser only letterboxes.
    const idleMs = typeof request.idleMs === 'number' && Number.isFinite(request.idleMs) && request.idleMs > 0 ? request.idleMs : 0;
    const offer = offerSizeOwner(core, paneId, socket, humanApprovalKeys ? Date.now() - idleMs : MACHINE_ACTIVITY);
    if (offer.owner) {
      const sized = core.resize(paneId, request.cols, request.rows);
      if (sized.exitCode === 0) { noteResize(core, paneId, { cols: request.cols, rows: request.rows }, 'viewer:local'); noteLocalViewer(core, paneId, socket, { cols: request.cols, rows: request.rows }); childTabsOf.get(core)?.redraw(paneId); }
      if (sized.exitCode !== 0 && sized.exitCode !== 1) { socket.end(`${JSON.stringify({ type: 'end', exitCode: sized.exitCode, message: sized.message })}\n`); return; }
    } else noteLocalViewer(core, paneId, socket, { cols: request.cols, rows: request.rows });   // remembered for when it is active
  }
  if (humanApprovalKeys) childTabsOf.get(core)?.viewed(paneId);
  attachState.sockets.add(socket);
  const dropView = core.trackView(paneId, socket);
  const detachLoopView = attachState.loopViews?.attach(paneId);
  // Only the full, authenticated human view represents selection; one-pane
  // attaches and machine clients must not replace the remembered location.
  if (request.focusEvents && humanApprovalKeys) core.rememberFocus(paneId);
  if (request.focusEvents && humanApprovalKeys && attachState.focusViews) {
    const views = attachState.focusViews.get(paneId) ?? new Set<Socket>();
    views.add(socket);
    attachState.focusViews.set(paneId, views);
  }
  let seq = 0;
  let acknowledged = 0;
  let lastKey: string | undefined;
  let back = 0;                  // how far this view is scrolled above the live bottom (as last shown)
  // ELS-SCROLLUP-NO-SNAP (대표 12-03 «스크롤업 하면 계속 하단으로 다시 내려옵니다»): a scrolled view holds its TEXT, not its
  // offset — `anchor` is the history line address (PtyHandle.historyLines) of the view's top row, so the pane printing
  // (a Claude Code spinner, a build log) grows the offset under it instead of dragging the view back to the bottom.
  // Follow resumes only when the person scrolls back down to the live bottom or types. A pane that cannot tell its
  // history (an older holder) keeps the offset from the bottom — it may drift with output but never snaps down.
  let anchor: number | undefined;
  // ELS-SCROLLBACK-REFLOW: this attach's own view of the pane — its anchor lives in its own address space, so a resize
  // re-wraps it to its own text whatever another client attached to the same pane is looking at.
  const reflowView = `attach-${attachViewGeneration}-${++attachViewSeq}`;
  let pendingScroll = 0;         // wheel / ctrl+b [ ] lines asked since the last frame (positive = older)
  let returns = 0;               // typing's return-to-bottom count — a return that lands mid-render wins over that render's offset
  let busy = false;
  // ELS-TYPING-LATENCY: a poke that lands while a frame is in flight (or while the socket is backed up) is remembered,
  // not dropped — otherwise the echo of the last typed key waited for the pane's NEXT output (an idle pane: forever).
  let dirty = false;
  let drainWait = false;
  let closed = false;
  // ELS-ATTACH-FRAME-DIFF (OP #127484 ③ — herdr protocol/render_ansi.rs pattern): an opted-in client gets only the
  // rows that changed since the frame it last received. `lastRows` is that frame's body; a full frame (the first
  // one, and any size/scroll-back change, where rows are not comparable) resets it and is what `lastKey` still keys on.
  const wantsDiff = request.diff === true;
  let lastRows: readonly string[] | undefined;
  const send = (value: object): void => { if (!closed && !socket.destroyed) socket.write(`${JSON.stringify(value)}\n`); };
  // ELS-INPUT-FAST-PATH (b): a per-key audit write is not part of typing. Accepted keys buffer here
  // and flush together — one disk write per burst (the first key starts a 500 ms unref'd timer; the
  // attach ending flushes the rest). A REFUSED input is a security event (ELS-SECURITY-AUDIT-IMMEDIATE,
  // OP #130745): it bypasses this buffer and lands in the ledger the moment the refusal happens —
  // never delayed, never dropped by a close race.
  const inputAudit: { op: 'input'; pane: string; text: string; exitCode: 0 | 1 | 2 }[] = [];
  let inputAuditTimer: ReturnType<typeof setTimeout> | undefined;
  const flushInputAudit = (): void => {
    if (inputAuditTimer !== undefined) { clearTimeout(inputAuditTimer); inputAuditTimer = undefined; }
    for (const record of inputAudit.splice(0)) appendSendAudit(auditDir, record);
  };
  const auditInputOutcome = (text: string, exitCode: 0 | 1 | 2): void => {
    if (exitCode === 0) {
      inputAudit.push({ op: 'input', pane: paneId, text, exitCode: 0 });
      if (inputAuditTimer === undefined) {
        inputAuditTimer = setTimeout(flushInputAudit, 500);
        inputAuditTimer.unref?.();
      }
    } else {
      appendSendAudit(auditDir, { op: 'input', pane: paneId, text, exitCode });
    }
  };
  // ELS-INPUT-FAST-PATH (OP #129755 / JUD-B #129747): a guarded delivery is async — its inspection
  // renders the screen — so a key typed behind it would overtake it on the PTY and in the audit
  // ledger. This attach chains its input lines in typed order while a guarded delivery is in
  // flight; with the chain empty a fast key stays fully synchronous (the latency budget lane).
  let inputFlight: Promise<void> | undefined;
  const settleInputFlight = (flight: Promise<void>): void => {
    const clear = (): void => { if (inputFlight === flight) inputFlight = undefined; };
    void flight.then(clear, clear);
  };
  const deliverGuarded = (text: string, raw: string): Promise<void> =>
    core.machineInput(paneId, raw).then(
      (done) => {
        auditInputOutcome(text, done.exitCode === 0 ? 0 : done.exitCode === 2 ? 2 : 1);
        if (done.exitCode !== 0) send({ type: 'error', message: done.message });
      },
      () => send({ type: 'error', message: 'els attach: input inspection failed; not sent' }),
    );
  const runInputLine = (text: string, raw: string): Promise<void> => {
    const fast = core.machineFastInput(paneId, raw);
      if (!('redirectToGuard' in fast)) {
        if (fast.exitCode !== 0) { send({ type: 'error', message: fast.message }); auditInputOutcome(text, fast.exitCode === 2 ? 2 : 1); }
        else auditInputOutcome(text, 0);
        return Promise.resolve();
      }
    return deliverGuarded(text, raw);
  };
  const tick = async (): Promise<void> => {
    if (closed) return;
    if (busy) { dirty = true; return; }
    if (request.frameAck && acknowledged < seq) { dirty = true; return; }
    if (socket.writableLength > ATTACH_MAX_QUEUED_BYTES) {
      dirty = true;
      if (!drainWait) { drainWait = true; socket.once('drain', () => { drainWait = false; if (dirty) poke(); }); }
      return;
    }
    dirty = false;
    busy = true;
    try {
      const lines = pendingScroll;
      const returnsAsked = returns;
      pendingScroll = 0;
      const historyBefore = core.historyLines?.(paneId, reflowView);
      if (historyBefore === undefined) { anchor = undefined; back = Math.max(0, back + lines); }
      else if (lines !== 0 || anchor !== undefined) anchor = (anchor ?? historyBefore) - lines;
      const screen = await core.frame(paneId, historyBefore !== undefined && anchor === undefined ? 0 : back, anchor, reflowView);
      if (closed) return;
      if (screen.exitCode !== 0) { send({ type: 'end', exitCode: 1, message: screen.message }); socket.end(); return; }
      const size = core.paneSize(paneId);
      // ELS-WHEEL-SCROLLBACK (OP #136704): the pane's own wheel lane — true while the pane's emulator is on an alternate
      // screen tracking its own mouse. The flag rides every frame, and a mode flip repaints, so the next frame carries it.
      const wheelPassthrough = core.wheelPassthrough?.(paneId) === true;
      // ELS-WHEEL-HISTORY: the full route (mouse report · ↑/↓ · els scrollback) — read after the frame's snapshot, so it is current.
      const wheelRoute = core.wheelRoute?.(paneId) ?? 'host';
      // A resize alone is a change too: the client repaints at the new size even when the text is the same.
      const shown = Number(/^\[screen \d+x\d+ scrolled-back=(\d+)\]\n/.exec(screen.message)?.[1] ?? 0);
      // The emulator resolved the anchor (clamped to what it kept): re-anchor on the row actually shown; at the live bottom, follow.
      const historyAfter = core.historyLines?.(paneId, reflowView);
      if (returns !== returnsAsked) { back = 0; anchor = undefined; }   // typed meanwhile: the next frame (already poked) is live
      else { back = shown; anchor = shown > 0 && historyAfter !== undefined && anchor !== undefined ? historyAfter - shown : undefined; }
      const key = `${size.cols}x${size.rows}\n${wheelRoute}\n${screen.message}`;
      if (key !== lastKey) {
        lastKey = key;
        const body = screen.message.replace(/^\[screen \d+x\d+ scrolled-back=\d+\]\n/, '').split('\n');
        let sentDiff = false;
        if (wantsDiff && lastRows !== undefined && lastRows.length === body.length && shown === 0) {
          const changed: { i: number; t: string }[] = [];
          for (let i = 0; i < body.length; i++) if (body[i] !== lastRows[i]) changed.push({ i: i + 1, t: body[i]! });
          // A rewrite of most of the screen pays more in JSON per row than one full frame — send the full frame instead.
          if (changed.length > 0 && changed.length <= Math.ceil(body.length * 0.6)) {
            send({ type: 'frame-diff', pane: paneId, seq: ++seq, cols: size.cols, rows: size.rows, back: shown, ...(isSizeOwner(core, paneId, socket) ? {} : { sizeOwner: false }), ...(wheelPassthrough ? { wheelPassthrough: true } : {}), ...(wheelRoute !== 'host' ? { wheelRoute } : {}), count: body.length, lines: changed });
            sentDiff = true;
          }
        }
        if (!sentDiff) send({ type: 'frame', pane: paneId, seq: ++seq, cols: size.cols, rows: size.rows, back: shown, ...(isSizeOwner(core, paneId, socket) ? {} : { sizeOwner: false }), ...(wheelPassthrough ? { wheelPassthrough: true } : {}), ...(wheelRoute !== 'host' ? { wheelRoute } : {}), screen: screen.message });
        lastRows = body;
      }
      if (attachState.stopping) { send({ type: 'end', exitCode: 1, message: 'the server is stopping' }); socket.end(); return; }
      if (!core.paneIsLive(paneId)) { send({ type: 'end', exitCode: 0, message: 'pane exited' }); socket.end(); }
    } finally { busy = false; }
    if (!closed && (dirty || pendingScroll !== 0)) poke();      // output or a scroll arrived while this frame was rendering
  };
  const poke = (): void => { tick().catch(() => { busy = false; }); };
  // 출처: seat-state/OP/orders/ELS-FIRST-RUN-UX-1119.md ④ p95 ≤ 50ms — PTY 데이터 이벤트 즉시 푸시 (attach 연결 = pane 스트림 구독)
  // ELS-SCROLLUP-NO-SNAP (대표 12-03): new pane output repaints but no longer returns a scrolled view to the bottom (the old
  // ELS-WHEEL-SCROLLBACK completion rule did — a pane that prints every second, like a Claude Code spinner, made reading
  // history impossible). The anchored frame renders the same text, so its key matches and nothing is sent while scrolled.
  // ELS-DRAG-COPY: a pane program's own OSC 52 clipboard write (its drag selection) goes on to the view, which copies it.
  const clipboardScan = createOsc52Scanner();
  const sub = core.onOutput?.(paneId, (data) => {
    if (typeof data === 'string') for (const text of clipboardScan.feed(data)) send({ type: 'clipboard', pane: paneId, text });
    poke();
  });
  // ELS-PTY-SNAPSHOT (내부 문서 `DESKTOP-APP` §4.3): subscribe before snapshot capture so bytes arriving during
  // render are queued (bounded by store.maxBytes), aligned atomically with screen capture, deduplicated against
  // snap.toOffset, and streamed strictly in offset order (0 duplicates · 0 gaps).
  let byteSub: { dispose(): void } | undefined;
  let discontSub: { dispose(): void } | undefined;
  let handleByteAck: ((seq: number) => void) | undefined;
  if (request.byteStream === true && attachState.ptyBytes) {
    const store = attachState.ptyBytes;
    let byteSeq = 0;
    let sentOffset = -1;
    let snapshotReady = false;
    let snapshotGen = 0;
    // Keep only sequence/length metadata per viewer. The bounded pane store is the backlog;
    // no per-viewer byte queue grows while the viewer is slow.
    const MAX_UNACKED_CHUNKS = 8; // not-policy: wire-protocol window (t3code OutputProtocol · 내부 문서 `DESKTOP-APP` §4.3), not an ops knob
    const MAX_UNACKED_BYTES = 64 * 1024; // not-policy: wire-protocol window (t3code OutputProtocol · 내부 문서 `DESKTOP-APP` §4.3), not an ops knob
    const wantsByteAck = request.byteAck === true;
    let byteAcked = 0;
    const unacked: Array<{ seq: number; length: number }> = [];
    let unackedBytes = 0;
    const emitByteChunk = (ev: PtyByteChunk): void => {
      if (closed || ev.endOffset <= sentOffset) return;
      const start = Math.max(0, sentOffset - ev.offset);
      const slice = ev.chunk.subarray(start);
      if (!slice.length) return;
      const offset = ev.offset + start;
      sentOffset = offset + slice.length;
      send({ type: 'pty-bytes', pane: paneId, seq: ++byteSeq, offset, endOffset: sentOffset, data: slice.toString('base64') });
    };
    const pendingChunks: PtyByteChunk[] = [];
    let pendingBytes = 0;
    let pendingOverflowed = false;
    let pump = (): void => {};
    const pushSnapshot = async (wantOffset: number | undefined, forceTruncated = false): Promise<void> => {
      const myGen = ++snapshotGen;
      snapshotReady = false;
      let snap = store.snapshot(paneId, wantOffset);
      let snapScreen = await core.frame(paneId, 0);
      if (closed || myGen !== snapshotGen || snapScreen.exitCode !== 0) return;
      let screenAligned = store.snapshot(paneId).toOffset === snap.toOffset;
      for (let attempt = 0; attempt < 4 && !screenAligned; attempt += 1) {
        const nextSnap = store.snapshot(paneId, wantOffset);
        const nextScreen = await core.frame(paneId, 0);
        if (closed || myGen !== snapshotGen || nextScreen.exitCode !== 0) return;
        snap = nextSnap;
        snapScreen = nextScreen;
        screenAligned = store.snapshot(paneId).toOffset === snap.toOffset;
      }
      if (pendingOverflowed) {
        const latest = store.snapshot(paneId, wantOffset);
        const latestScreen = await core.frame(paneId, 0);
        if (closed || myGen !== snapshotGen || latestScreen.exitCode !== 0) return;
        screenAligned = store.snapshot(paneId).toOffset === latest.toOffset;
        snap = { ...latest, truncated: true };
        snapScreen = latestScreen;
        pendingOverflowed = false;
      } else if (forceTruncated) {
        snap = { ...snap, truncated: true };
      }
      if (!screenAligned) {
        // Continuous output prevented a quiet screen/byte boundary: advance snap to latest offset so
        // bytes already rendered in snapScreen are never re-sent as duplicate post-snapshot pty-bytes,
        // and surface screenAligned=false while scheduling a fresh frame tick.
        const latest = store.snapshot(paneId, wantOffset);
        snap = forceTruncated || snap.truncated ? { ...latest, truncated: true } : latest;
      }
      const size = core.paneSize(paneId);
      send({
        type: 'pty-snapshot',
        pane: paneId,
        cols: size.cols,
        rows: size.rows,
        screen: snapScreen.message,
        baseOffset: snap.baseOffset,
        fromOffset: snap.fromOffset,
        offset: snap.toOffset,
        truncated: snap.truncated,
        screenAligned,
        bytes: snap.bytes.toString('base64'),
      });
      sentOffset = Math.max(sentOffset, snap.toOffset);
      snapshotReady = true;
      pendingBytes = 0;
      for (const ev of pendingChunks.splice(0)) emitByteChunk(ev);
      if (wantsByteAck) pump();
      if (!screenAligned) poke();
    };
    pump = (): void => {
      if (!snapshotReady || closed) return;
      while (unacked.length < MAX_UNACKED_CHUNKS && unackedBytes < MAX_UNACKED_BYTES) {
        const snap = store.snapshot(paneId, sentOffset);
        if (snap.fromOffset !== sentOffset) {
          // The shared ring evicted unsent bytes. Invalidate the old window before
          // emitting an explicitly truncated snapshot; sequence numbers never reset.
          snapshotReady = false;
          unacked.length = 0;
          unackedBytes = 0;
          byteAcked = byteSeq;
          void pushSnapshot(undefined, true).catch(() => socket.destroy());
          return;
        }
        if (!snap.bytes.length) return;
        const data = snap.bytes.subarray(0, MAX_UNACKED_BYTES - unackedBytes);
        const offset = sentOffset;
        sentOffset += data.length;
        const seq = ++byteSeq;
        unacked.push({ seq, length: data.length });
        unackedBytes += data.length;
        send({ type: 'pty-bytes', pane: paneId, seq, offset, endOffset: sentOffset, data: data.toString('base64') });
      }
    };
    handleByteAck = (ack: number): void => {
      // Reject future, duplicate and pre-resync ACKs; ACKs are cumulative.
      if (!wantsByteAck || !Number.isSafeInteger(ack) || ack <= byteAcked || ack > byteSeq) return;
      byteAcked = ack;
      while (unacked.length && unacked[0]!.seq <= ack) unackedBytes -= unacked.shift()!.length;
      pump();
    };
    byteSub = store.subscribe(paneId, (ev) => {
      if (wantsByteAck) { pump(); return; }
      if (!snapshotReady) {
        pendingChunks.push(ev);
        pendingBytes += ev.chunk.length;
        while (pendingBytes > store.maxBytes && pendingChunks.length > 0) {
          const dropped = pendingChunks.shift()!;
          pendingBytes -= dropped.chunk.length;
          pendingOverflowed = true;
        }
        return;
      }
      emitByteChunk(ev);
    });
    // Notify active byte-stream clients immediately on write-failure / legacy-holder / restart discontinuity
    // by sending a fresh resync snapshot with truncated=true instead of pretending offsets stayed contiguous.
    discontSub = store.subscribeDiscontinuity(paneId, () => {
      if (closed) return;
      snapshotReady = false;
      // ELS-PTY-BYTE-ACK: a resync snapshot resets the offset world — the ack window starts fresh too.
      unacked.length = 0;
      unackedBytes = 0;
      byteAcked = byteSeq;
      void pushSnapshot(undefined, true).catch(() => { /* regular frame tick handles errors/end */ });
    });
    void (async () => {
      try {
        const wantOffset = typeof request.afterOffset === 'number' && Number.isSafeInteger(request.afterOffset) && request.afterOffset >= 0
          ? request.afterOffset
          : undefined;
        await pushSnapshot(wantOffset);
      } catch { /* regular frame tick handles errors/end */ }
    })();
  }
  // ELS-FIRST-RUN-FU3 ②: subscribed → no screen poll (no re-render, no re-sent frame); only a liveness check. A PTY without
  // an output event keeps the old 100 ms poll.
  const liveness = (): void => {
    if (closed || core.paneIsLive(paneId)) return;
    poke();   // one last frame (the screen it left) and the «pane exited» end
  };
  const timer = sub ? setInterval(liveness, ATTACH_LIVENESS_MS) : setInterval(poke, ATTACH_POLL_MS);
  timer.unref?.();
  const stop = (): void => {
    closed = true;
    clearInterval(timer);
    sub?.dispose();
    byteSub?.dispose();
    discontSub?.dispose();
    attachState.sockets.delete(socket);
    dropView();
    detachLoopView?.();
    // ELS-OP-INPUT-FLICKER: the owner left — the latest active remaining view's size applies.
    core.releasePopupInput?.(paneId, desktopController);
    const promoted = dropLocalViewer(core, paneId, socket);
    if (promoted && core.resize(paneId, promoted.cols, promoted.rows).exitCode === 0) noteResize(core, paneId, promoted, 'viewer:local(promoted)');
    const views = attachState.focusViews?.get(paneId);
    views?.delete(socket);
    if (views?.size === 0) attachState.focusViews?.delete(paneId);
    // The close flush waits for an in-flight guarded delivery: every input line leaves exactly one row.
    void (inputFlight ?? Promise.resolve()).then(flushInputAudit);
  };
  socket.on('close', stop);
  socket.on('error', stop);
  poke();
  lines.onLine((line) => {
    let message: ElsRequest;
    try { message = JSON.parse(line) as ElsRequest; } catch { send({ type: 'error', message: 'els attach: malformed line' }); return; }
    if (!isRequestObject(message)) { send({ type: 'error', message: 'els attach: malformed line' }); return; }
    // JUD #39096 ⓒ: attach 뒤의 각 input/resize 줄도 문의 같은 판정을 통과한다 (principal 은 문에서 정한 역할).
    if (message.op === 'input' || message.op === 'resize') {
      const verdict = judge?.(message);
      if (verdict && !verdict.allow) { send({ type: 'error', message: verdict.reason ?? 'els: denied' }); return; }
    }
    if (message.op === 'frame-ack') {
      if (request.frameAck && Number.isSafeInteger(message.seq) && message.seq === seq && message.seq > acknowledged) { acknowledged = message.seq; poke(); }
    } else if (message.op === 'byte-ack') {
      // ELS-PTY-BYTE-ACK: viewer confirms receipt of byte chunk `seq` → retire it, free the window, drain parked chunks.
      handleByteAck?.(message.seq);
    } else if (message.op === 'focus-ack') {
      const pending = typeof message.id === 'string' ? attachState.focusPending?.get(message.id) : undefined;
      if (pending?.socket === socket && typeof message.accepted === 'boolean') pending.resolve(message.accepted);
    } else if (message.op === 'scroll') {
      if (Number.isInteger(message.lines)) { pendingScroll += message.lines; poke(); }
    } else if (message.op === 'input') {
      if (back > 0 || anchor !== undefined || pendingScroll !== 0) { back = 0; anchor = undefined; pendingScroll = 0; returns += 1; poke(); }   // typing returns to the live bottom
      // ELS-OP-INPUT-FLICKER (herdr semantics): typing in a view that is not the size owner makes it the owner and moves
      // the PTY to its rect once; typing again in the owner changes nothing.
      // ELS-PER-CLIENT-FOCUS: a machine attach's keys never move a person's view off its size.
      const claimed = offerSizeOwner(core, paneId, socket, humanApprovalKeys ? Date.now() : MACHINE_ACTIVITY).size;
      if (claimed && core.resize(paneId, claimed.cols, claimed.rows).exitCode === 0) { noteResize(core, paneId, claimed, 'viewer:local(active)'); childTabsOf.get(core)?.redraw(paneId); poke(); }
      // ELS-INPUT-FAST-PATH (OP #128948 1순위): a typed key is latency itself — the door already authenticated this
      // attach line, so an ordinary key goes straight to the PTY: no screen render, no pane lock (never queues behind
      // a `do`), no synchronous audit write. Approval letters and control bytes keep the guarded machine lane, and
      // only the server-minted owner credential may type a decision key (humanApprovalKeys above).
      // ELS-TYPING-LATENCY: the app view turns bracketed paste on at the person's terminal (ENTER_VIEW ?2004h), so a
      // paste arrives as ONE input line wrapped in ESC[200~ … ESC[201~. The owner's markers stay only when the pane
      // program asked for bracketed paste; a pane-credential attach never carries them (its guarded lane treats ESC as
      // a control byte and would refuse the whole paste).
      const keepPaste = humanApprovalKeys && core.bracketedPaste?.(paneId) === true;
      const typed = typeof message.bytes === 'string' && !keepPaste && message.bytes.includes('\u001b[20') ? stripPasteMarkers(message.bytes) : message.bytes;
      if (humanApprovalKeys) {
        if (core.workspaceOf?.(paneId)?.name === POPUP_WS) core.takePopupInput(paneId, desktopController);
        // LOOP-TAB-TALK: the owner credential's keys are the person's — the pane can ask `status` who wrote last.
        const done = typeof core.personInput === 'function' ? core.personInput(paneId, typed) : core.input(paneId, typed);
        // ELS-SECURITY-AUDIT-IMMEDIATE (JUD-B #132138 / OP #132151): a decision key typed on the
        // owner credential is a security event — its row lands in the ledger the moment it is
        // typed. The 500 ms burst buffer belongs to ordinary typing, not to approvals/risk keys.
        appendSendAudit(auditDir, { op: 'input', pane: paneId, text: typeof typed === 'string' ? typed : '', exitCode: done.exitCode === 0 ? 0 : done.exitCode === 2 ? 2 : 1 });
        if (done.exitCode !== 0) send({ type: 'error', message: done.message });
      } else {
        const text = typeof typed === 'string' ? typed : '';
        if (inputFlight === undefined) {
          // The chain is empty: a fast key takes no async hop (the latency budget); a guarded key starts now.
          const fast = core.machineFastInput(paneId, typed);
          if (!('redirectToGuard' in fast)) {
            if (fast.exitCode !== 0) { send({ type: 'error', message: fast.message }); auditInputOutcome(text, fast.exitCode === 2 ? 2 : 1); }
            else auditInputOutcome(text, 0);
          } else {
            const flight = deliverGuarded(text, typed);
            inputFlight = flight;
            settleInputFlight(flight);
          }
        } else {
          // A guarded delivery is in flight: this key waits behind it, in typed order.
          const flight = inputFlight.then(() => runInputLine(text, typed));
          inputFlight = flight;
          settleInputFlight(flight);
        }
      }
    } else if (message.op === 'resize') {
      // ELS-OP-INPUT-FLICKER: only the size owner (the last active view) resizes the PTY — its terminal resize or its
      // re-assert. Another view's size is remembered for when it becomes active, never applied (it letterboxes).
      if (!localResizeAllowed(core, paneId, socket)) { noteLocalViewer(core, paneId, socket, { cols: message.cols, rows: message.rows }); return; }
      const done = core.resize(paneId, message.cols, message.rows);
      if (done.exitCode !== 0) send({ type: 'error', message: done.message });
      else { noteResize(core, paneId, { cols: message.cols, rows: message.rows }, 'viewer:local'); noteLocalViewer(core, paneId, socket, { cols: message.cols, rows: message.rows }); childTabsOf.get(core)?.redraw(paneId); poke(); }
    } else send({ type: 'error', message: 'els attach: only input, resize and scroll are accepted here' });
  });
}

const PASTE_BEGIN = '\u001b[200~';
const PASTE_END = '\u001b[201~';
/** ELS-TYPING-LATENCY: a paste's bracketed-paste markers removed — the pasted text itself is kept as typed. */
export const stripPasteMarkers = (bytes: string): string => bytes.split(PASTE_BEGIN).join('').split(PASTE_END).join('');

const isRequestObject = (value: unknown): value is ElsRequest => typeof value === 'object' && value !== null && !Array.isArray(value);

// JUD #39053 ⓒ1 — the door lives in the server. The role comes from the server's own ledger
// (a pane token it minted at spawn), never from what the client says about itself.
export interface RequestGuard {
  classify(claim: { token?: unknown; pid?: unknown }): ServerRole;
  paneBinding?(token: string): { readonly pid: number; readonly start: string; readonly generation: string } | undefined;
  authorize(role: ServerRole, request: ElsRequest): { readonly allow: boolean; readonly reason?: string; readonly verifiedRequest?: ElsRequest };
  audit(request: ElsRequest, role: ServerRole, reason: string, pid: number | undefined, claimedPid?: number): void;
  /** JUD #39057 ⓒ1② — record the requester's role so the pane spawned by this `new` inherits it. */
  /** JUD #39057 ⓒ1③ — `els seat set OP`: the owner's explicit OP registration. */
  seatSet(request: { op: 'seat-set'; seat: string }): ElsResult;
}

export function registerSeatRuntime(request: { op: 'seat-set'; seat: string; runtime?: RuntimeClaim }, guard: Pick<RequestGuard, 'seatSet'>,
  registry: (Pick<SeatRuntimeRegistry, 'register' | 'registrationToken' | 'clear'> & Partial<Pick<SeatRuntimeRegistry, 'checkpoint'>>) | undefined, pid: number | undefined, uid: number | undefined,
  baseline: RuntimeProcess | undefined, publish: (token: string) => void, paneBinding?: { pid: number; start: string }, bindingStillLive?: () => boolean): ElsResult {
  if (request.seat !== 'OP' || request.runtime === undefined) return guard.seatSet(request);
  const restore = registry?.checkpoint?.();
  if (!registry?.register(pid, uid, baseline, request.runtime, paneBinding)) return { exitCode: 1, message: 'els seat set: cannot verify the live OP runtime' };
  if (bindingStillLive && !bindingStillLive()) {
    if (restore) restore(); else registry.clear();
    return { exitCode: 1, message: 'els seat set: pane changed during registration' };
  }
  try {
    const token = registry.registrationToken();
    if (!token) throw new Error('missing registration credential');
    publish(token);
  } catch {
    if (restore) restore(); else registry.clear();
    return { exitCode: 1, message: 'els seat set: cannot publish OP runtime credential' };
  }
  return guard.seatSet(request);
}

/** JUD #39484 — owner-issued actor binding. The client names only a pane; PID and generation come from this server's live holder ledger. */
export function handleSeatBind(request: { op: 'seat-bind'; seat: string; pane: string }, role: ServerRole,
  core: Pick<ElsCore, 'seatBindings' | 'paneProcessBinding'>,
  bindings: { issue(seat: string, paneId: string, primaryPid: number, generation: string,
    approvedChild?: number | { pid: number; start: string }): boolean },
  requesterPid?: number): ElsResult {
  if (request.seat !== 'OP') return { exitCode: 2, message: 'els seat bind: only OP is supported' };
  if (!isServerOwnerRole(role)) return { exitCode: 1, message: 'els seat bind: server owner credential required' };
  const seats = core.seatBindings().filter(row => row.pane === request.pane);
  if (seats.some(row => row.seat !== 'OP') || seats.length > 1)
    return { exitCode: 1, message: 'els seat bind: pane belongs to another seat' };
  const current = core.paneProcessBinding(request.pane);
  if (!current) return { exitCode: 1, message: 'els seat bind: live holder required' };
  const seat = seats[0];
  if (seat && (current.pid !== seat.pid || current.start !== seat.start || current.generation !== seat.generation))
    return { exitCode: 1, message: 'els seat bind: pane generation changed' };
  // JUD #128532: bind the requesting peer — the pane holder itself, or exactly the direct child
  // it approves — at issuance. A same-shell sibling never becomes the authority subject.
  try {
    if (!bindings.issue('OP', request.pane, current.pid, current.generation,
      requesterPid !== undefined && requesterPid !== current.pid ? requesterPid : undefined))
      return { exitCode: 1, message: 'els seat bind: actor binding refused' };
  } catch { return { exitCode: 1, message: 'els seat bind: actor binding refused' }; }
  return { exitCode: 0, message: `els seat: OP actor bound to ${request.pane}` };
}

/** ELS-TOOL-SHELL-PROOF: a tab whose every pane is registered to the seat — the tab's owner renames/closes it
 *  from its own tool shell (the same principal the close-tab ownership check accepts). Panes spawned parentless
 *  carry no ownerSeat, so a foreign or parentless-spawned seat never inherits this. */
function tabOwnedBySeat(journal: ReturnType<typeof loadJournal>, tabId: string, seat: string): boolean {
  const panes = journal.panes.filter(pane => pane.tabId === tabId);
  return panes.length > 0 && panes.every(pane => pane.ownerSeat === seat);
}

type CloseRequest = Extract<ElsRequest, { op: 'close' | 'close-tab' | 'close-workspace' }>;
const isCloseRequest = (request: ElsRequest): request is CloseRequest =>
  request.op === 'close' || request.op === 'close-tab' || request.op === 'close-workspace';

function closeAuditTarget(stateRoot: string, request: CloseRequest, core: ElsCore | undefined) {
  const journal = loadJournal(elsJournalPath(stateRoot));
  if (request.op === 'close') {
    const pane = typeof request.pane === 'string' ? request.pane : '';
    const id = pane ? core?.paneExists(pane) ?? pane : '';
    const row = journal.panes.find(p => p.id === id);
    const tab = journal.tabs.find(t => t.id === row?.tabId);
    return { pane: id, tab: tab?.id, label: tab?.label ?? '', workspace: journal.workspaces.find(w => w.id === tab?.workspaceId)?.name };
  }
  if (request.op === 'close-tab') {
    const tab = typeof request.tab === 'string' ? request.tab : '';
    const row = journal.tabs.find(t => t.id === tab);
    const paneIds = journal.panes.filter(p => p.tabId === row?.id).map(p => p.id);
    return { tab, label: row?.label ?? '', workspace: journal.workspaces.find(w => w.id === row?.workspaceId)?.name,
      panes: paneIds.length, paneIds };
  }
  const ref = typeof request.ws === 'string' ? request.ws : '';
  const workspace = findWorkspace(journal, ref);
  const tabs = journal.tabs.filter(t => t.workspaceId === workspace?.id).map(t => ({
    tab: t.id, label: t.label, paneIds: journal.panes.filter(p => p.tabId === t.id).map(p => p.id),
  }));
  return { workspace: workspace?.name ?? ref, panes: tabs.reduce((count, tab) => count + tab.paneIds.length, 0), tabs };
}

export function serveConnection(ready: Promise<ElsCore | undefined>, socket: Socket, stateRoot: string, externalLookup: SeatLookup, guardRef: { current: RequestGuard | undefined }, sendAuditDir: string = dirname(elsSocketPath(stateRoot)), attachState: AttachState = { sockets: new Set<Socket>(), stopping: false }, toolDoor = false, runtimeRegistry?: SeatRuntimeRegistry, injectedSeatLookup = false, actorBindings?: ActorBindings, adoptNonce?: () => string | undefined, adoptSecret?: (pane: string) => string | undefined, serverIdentity?: { readonly pid: number; readonly start: string }, masterPeer: MasterPeerVerifier = (peerPid, expectStart) => claudeOpMasterPeer({ pid: peerPid, expectStart, stateRoot }), peerCredDeps?: ElsPeerCredDeps): void {
  // Capture before any credential syscall; sampling afterward permits a newly reused PID.
  const readPeerPid = peerCredDeps?.peerPid ?? peerPid;
  const readProcessIdentity = peerCredDeps?.processIdentity ?? processIdentity;
  const beforePidLookup = Date.now();
  const uid = peerUid(socket);
  const pid = readPeerPid(socket);
  const rawPeerIdentity = readProcessIdentity(pid);
  const baseline = baselineBeforePidLookup(rawPeerIdentity, pid, beforePidLookup)
    ?? verifyLinuxFreshPeerBaseline(socket, pid, rawPeerIdentity, readProcessIdentity, peerCredDeps?.peerPidfdPid);
  const observedRuntimePeer = pid === undefined ? undefined : runtimeProcessIdentity(pid);
  const runtimeBaseline = (() => {
    if (!observedRuntimePeer) return undefined;
    if (typeof observedRuntimePeer.startedMs === 'number') {
      if (observedRuntimePeer.startedMs < beforePidLookup) return observedRuntimePeer;
      return verifyLinuxFreshPeerBaseline(socket, pid, observedRuntimePeer, p => p === undefined ? undefined : runtimeProcessIdentity(p), peerCredDeps?.peerPidfdPid);
    }
    const birth = observedRuntimePeer.start.split(':').map(Number);
    return birth.length === 2 && birth.every(Number.isSafeInteger)
      && birth[0]! * 1000 + Math.floor(birth[1]! / 1000) < beforePidLookup ? observedRuntimePeer : undefined;
  })();
  let runtimeToken: string | undefined;
  let localOperatorJudged = false;
  const seatLookup: SeatLookup = async (lookupPid, lookupBaseline) => {
    const external = await externalLookup(lookupPid, lookupBaseline);
    // JUD #39484 — an owner-issued actor binding wins only when it matches the external
    // lookup; disagreement is ambiguity, never a choice by precedence.
    const issued = verifiedActor(lookupPid, lookupBaseline);
    if (issued) {
      if (external && external.seat !== 'unknown' && (external.pane !== issued.role.pane || external.seat !== issued.role.seat)) return undefined;
      return { pane: issued.role.pane, seat: issued.role.seat, anchor: lookupBaseline, runtimeLive: issued.current };
    }
    const key = lookupPid === pid && runtimeRegistry?.matches(pid, uid, runtimeBaseline, runtimeToken) ? runtimeRegistry.key() : undefined;
    const descendant = runtimeRegistry?.isDescendant(pid, uid, runtimeBaseline) === true;
    // CLAUDE-OP-PROXY-IDENTITY — on the tool door, the verified CEO-proxy session is a verified OP tool seat
    // (kernel ancestry to the granted Claude Code process · audited · noticed); a self-declared label never is.
    if (!key && toolDoor && lookupPid === pid && !descendant && (!external || external.seat === 'unknown' || isOpFaceSeat(external.seat))) {
      const proxied = proxyPeerAuthority({ pid, expectStart: runtimeBaseline?.start, op: 'els-act' });
      if (proxied) return { seat: 'OP', pane: `proxy:${proxied.grantId.slice(0, 12)}`, runtimeLive: proxied.live };
    }
    // ELS-CLAUDE-OP-MASTER ⊕ ELS-CLAUDE-OP-PANE-PROOF: on the main socket the verified Claude OP session (proxy grant,
    // recognised Claude Code session in seats/OP, or explicit CLAUDE-OP control-allow principal for same-uid non-hand caller)
    // is the OP seat (claude-op-master.ts) — even when externalLookup already saw OP/CLAUDE-OP, never for a registered
    // runtime's descendant, never over another seat's verified pane, never under a non-OP/non-CLAUDE-OP pane.
    if (!key && !toolDoor && lookupPid === pid && !descendant && (!external || external.seat === 'unknown' || isOpFaceSeat(external.seat) || external.seat === 'CLAUDE-OP')) {
      const master = await masterSeat();
      if (master) return master;
    }
    if (!key) return (toolDoor || descendant) && !injectedSeatLookup && isOpFaceSeat(external?.seat) ? undefined : external;
    if (external && !isOpFaceSeat(external.seat)) return undefined;
    return { seat: 'OP', pane: key, runtimeLive: () => runtimeRegistry?.isLiveGeneration(key) === true };
  };
  /**
   * The seat the server lists for a pane (upper case), or null (no seat · unknown pane · unreadable). Derived from the pane's
   * spawn cwd ⊕ command (core paneSeat), so it is NOT a seat proof: use it only to lift the master-promotion block, where the
   * verified Claude OP session (masterPeer) still decides (review #41395).
   */
  const listedPaneSeat = (core: ElsCore, pane: string): string | null => {
    try {
      const listed = JSON.parse(core.list().message) as { panes?: Array<{ pane: string; seat?: string | null }> };
      return listed.panes?.find(row => row.pane === pane)?.seat?.toUpperCase() ?? null;
    } catch { return null; }
  };
  /** The els pane this caller runs under (undefined = none) and that pane's seat (null = no seat or unreadable). */
  const ancestorPaneSeat = async (core: ElsCore): Promise<{ underPane: boolean; ancestorPaneSeat?: string | null }> => {
    const ancestor = await resolveAncestorPane(pid, baseline, core.shellPids(), { identity: readProcessIdentity });
    if (!ancestor) return { underPane: false };
    try {
      const listed = JSON.parse(core.list().message) as { panes?: Array<{ pane: string; seat?: string | null }> };
      return { underPane: true, ancestorPaneSeat: listed.panes?.find(row => row.pane === ancestor.pane)?.seat ?? null };
    } catch { return { underPane: true, ancestorPaneSeat: null }; }
  };
  let masterMemo: Promise<MasterPeerSeat | undefined> | undefined;
  /** The pane whose hand credential this connection presented (undefined = none, or an OP credential). */
  let claimedHandPane: string | undefined;
  /** ELS-CLAUDE-OP-MASTER ⊕ ELS-CLAUDE-OP-PANE-PROOF — once per connection: verified Claude OP session or explicit control-allow CLAUDE-OP principal outside any non-OP pane = OP seat. */
  const masterSeat = (): Promise<MasterPeerSeat | undefined> => (masterMemo ??= (async () => {
    try {
      const core = await ready;
      if (!core) return undefined;
      // ELS-CLAUDE-OP-PANE-PROOF (대표 12-01 15:5x «els 안에 등록된 탭이고 심지어 OP 대행 신분인데 안되면 이상하죠»): a restart
      // re-registers a surviving pane's token from its holder with the journal's ownerSeat only, so a legacy OP pane (seat known
      // only from its seat folder: `claude` in seats/OP) comes back as a seatless «hand». A credential of a pane the server lists
      // as an OP/CLAUDE-OP seat is not «another seat's pane» — only a non-OP pane's credential still blocks the promotion (MF1 #41260).
      const claimedSeat = claimedHandPane !== undefined ? listedPaneSeat(core, claimedHandPane) : null;
      if (claimedHandPane !== undefined && !isOpFaceSeat(claimedSeat) && claimedSeat !== 'CLAUDE-OP') return undefined;
      const where = await ancestorPaneSeat(core);
      const anc = (where.ancestorPaneSeat ?? '').toUpperCase();
      if (where.underPane && !isOpFaceSeat(anc) && anc !== 'CLAUDE-OP') return undefined;
      const verified = masterPeer(pid, runtimeBaseline?.start)
        ?? (localOperatorAllowed(uid, process.getuid?.()) ? claudeOpControlAllowProof(loadAllowList(sendAuditDir)) : undefined);
      return claudeOpMasterSeat({ verified, ...where });
    } catch { return undefined; }
  })());
  let handled = false;
  let role: ServerRole = { kind: 'outsider', note: 'no pane credential' };
  let claimedPid: number | undefined;
  let paneToken: string | undefined;
  // JUD #39096 must ⓑ: settle `role` before the door judges — a no-token caller may be a
  // ledger-verified OS peer (peer 판정 함수 재사용). The connection's FIRST lookup is shared by the
  // role door and the control door's initial seat: one lookup, both doors (lookups are counted literally).
  let roleReady: Promise<void> = Promise.resolve();
  let authPending = false;
  let authSeen = false;
  let rejectedPaneCredential = false;
  /** TRUST-RELAX — this same-uid connection presented a pane token it could not prove: it is the local operator. */
  let operatorFallback = false;
  let boundCore: ElsCore | undefined;
  const deferredLines: string[] = [];
  let deferredChars = 0;
  let closed = false;
  let ending = false;
  const paneRoleValid = (): boolean => {
    if (isServerOwnerRole(role) || (role.kind !== 'op' && role.kind !== 'hand')) return true;
    const core = boundCore;
    const pane = role.pane;
    if (!core || !paneToken) return false;
    const binding = () => {
      const minted = guardRef.current?.paneBinding?.(paneToken!);
      const live = core.paneProcessBinding(pane);
      return minted && live && minted.pid === live.pid && minted.start === live.start && minted.generation === live.generation ? minted : undefined;
    };
    const shells = () => core.shellPids();
    // ELS-TOOL-SHELL-PROOF: a tool shell spawned without a controlling tty (`setsid` — Claude Code·codex `hand`
    // Bash) has no tty to pin, so the tty-pinned proof alone degraded every such shell to the local-operator
    // fallback (auth-fallback:unprovable-pane-credential ×150-200/h) — an agent wearing the person-only
    // operator role. The same descent is provable ttyless (start-time birth, exact claimed pane, stable chain),
    // which keeps the seat's own pane role instead. See verifyPanePeerTtyless for the discipline.
    return verifyPanePeer(pid, baseline, pane, binding, shells, readProcessIdentity) || verifyPanePeerTtyless(pid, uid, pane, binding, shells, runtimeBaseline);
  };
  /** JUD #39484 — capture the exact issuance once, then re-verify that same capture per message. */
  function verifiedActor(lookupPid: number | undefined, lookupBaseline: ProcessIdentity | undefined):
    { role: Extract<ServerRole, { kind: 'peer' }>; current: () => boolean } | undefined {
    if (!actorBindings || uid === undefined || lookupPid === undefined || lookupPid !== pid || !lookupBaseline
      || (role.kind !== 'op' && role.kind !== 'hand') || !paneRoleValid()) return undefined;
    const captured = actorBindings.capture(lookupPid, lookupBaseline);
    if (!captured || captured.pane !== role.pane || !isOpFaceSeat(captured.seat) || !actorBindings.isCurrent(captured)) return undefined;
    return { role: { kind: 'peer', pid: lookupPid, pane: captured.pane, seat: captured.seat, uid },
      current: () => actorBindings.isCurrent(captured) };
  }
  let doorSeat: Promise<PeerSeat | undefined> | undefined;
  const firstSeat = () => (doorSeat ??= (async () => { try { return await seatLookup(pid, baseline); } catch { return undefined; } })());
  /** Once the first line was `attach`: where later lines go. Until the owner is ready they are kept, then replayed in order. */
  let attachLine: ((line: string) => void) | undefined;
  const earlyLines: string[] = [];
  let earlyChars = 0;
  // Capture targets before dispatch removes them and write the outcome at the socket reply boundary.
  let closeRequest: CloseRequest | undefined;
  let closeTarget: ReturnType<typeof closeAuditTarget> | undefined;
  let closeRole: ServerRole | undefined;
  let closeCore: ElsCore | undefined;
  const snapshotClose = (request: CloseRequest, core: ElsCore | undefined) => {
    try { return closeAuditTarget(stateRoot, request, core); }
    catch { return undefined; } // An unreadable journal cannot prevent the request or its audit.
  };
  const recordClose = (result: ElsResult): void => {
    const request = closeRequest;
    if (!request) return;
    closeRequest = undefined;
    const caller = closeRole ?? role;
    const identity = closeAuditActor(caller);
    const metadata = request as CloseRequest & { origin?: unknown; reason?: unknown };
    const origin = metadata.origin === 'cli' || metadata.origin === 'desktop' ? metadata.origin : 'socket';
    const target = closeTarget ?? snapshotClose(request, closeCore);
    controlAudit(sendAuditDir, {
      event: 'els.close', op: request.op, action: request.op, ...identity, origin,
      ...(identity.actor !== 'unknown' && isActingSeat(sendAuditDir, identity.actor) ? { actingOp: true } : {}),
      ...(request.op === 'close' && typeof request.pane === 'string' ? { pane: request.pane } : {}),
      ...(request.op === 'close-tab' && typeof request.tab === 'string' ? { tab: request.tab } : {}),
      ...(request.op === 'close-workspace' && typeof request.ws === 'string' ? { workspace: request.ws } : {}),
      label: '', ...target, confirmed: request.confirmed === true,
      peerPid: pid ?? 'unknown', ...(claimedPid !== undefined ? { claimedPid } : {}),
      result: result.exitCode === 0 ? 'ok' : 'refused',
      ...(result.exitCode !== 0 ? { reason: result.message } : {}),
      ...(typeof metadata.reason === 'string' && metadata.reason.trim() ? {
        reason: metadata.reason, ...(result.exitCode !== 0 ? { refusal: result.message } : {}),
      } : {}),
    });
  };
  const answer = (result: ElsResult): void => {
    recordClose(result);
    if (closed || ending || socket.destroyed) return;
    ending = true;
    deferredLines.length = 0;
    earlyLines.length = 0;
    socket.end(`${JSON.stringify(result)}\n`);
  };
  const bufferEarly = (line: string): void => {
    earlyChars += line.length + 1;
    if (earlyChars > MAX_REQUEST_CHARS || earlyLines.length >= MAX_PENDING_LINES) { answer({ exitCode: 2, message: 'els: request too large' }); return; }
    earlyLines.push(line);
  };
  /** Post-door handling: seat-set, then spawn-parent capture, attach, or dispatch (JUD #39096 ⓑ restructure). */
  const serveTail = (request: ElsRequest, guard: RequestGuard | undefined,
    authorizedActor?: ReturnType<typeof verifiedActor>): void => {
    if (closed || ending || socket.destroyed) return;
    if (attachState.stopping) { answer({ exitCode: 1, message: 'els: the server is stopping' }); return; }
    if (!paneRoleValid()) {
      answer({ exitCode: 1, message: 'els: pane credential denied — socket peer is not a live descendant of that pane' });
      return;
    }
    // JUD #39484 ②③ — the captured actor is re-checked at execution, not only at the door.
    const issued = authorizedActor ?? verifiedActor(pid, baseline);
    if (issued && !issued.current()) {
      answer({ exitCode: 1, message: 'els: denied — actor binding is stale' });
      return;
    }
    const effectiveRole = issued?.role ?? role;
    if (isCloseRequest(request)) closeRole = effectiveRole;
    // Registered runtime descendants follow tool policy even through the human socket.
    // Classify by OS ancestry, not the optional token, which only grants authority.
    const effectiveToolDoor = toolDoor || issued !== undefined
      || (request.op !== 'seat-set' && runtimeRegistry?.isDescendant(pid, uid, runtimeBaseline) === true);
    if (effectiveToolDoor && (request.op === 'input' || request.op === 'attach' || request.op === 'send' || request.op === 'send-verified')) {
      answer({ exitCode: 2, message: 'els: raw input, send and attach are unavailable on the tool socket' });
      return;
    }
    // seat-set never reaches core dispatch: it is the auth ledger's own mutation.
    if (request.op === 'seat-set' && guard) {
      void ready.then((core): ElsResult => {
        if (!core) return { exitCode: 1, message: 'els: the server is stopping' };
        const pane = role.kind === 'op' && !isServerOwnerRole(role) ? role.pane : undefined;
        const binding = pane ? core.paneProcessBinding(pane) : undefined;
        if (pane && !binding) return { exitCode: 1, message: 'els seat set: cannot verify the live pane' };
        const registered = registerSeatRuntime(request, guard, runtimeRegistry, pid, uid, runtimeBaseline, token => {
          const target = join(dirname(elsSocketPath(stateRoot)), 'runtime-token');
          const temp = `${target}.${randomBytes(12).toString('hex')}.tmp`;
          try {
            writeFileSync(temp, token, { mode: 0o600, flag: 'wx' });
            renameSync(temp, target);
          } finally { try { unlinkSync(temp); } catch { /* already renamed or never created */ } }
        }, binding, pane && binding ? () => {
          const live = core.paneProcessBinding(pane);
          return !!live && live.pid === binding.pid && live.start === binding.start && live.generation === binding.generation;
        } : undefined);
        // TRUST-RELAX (대표 12-01 11:2x): a same-uid local operator whose runtime claim cannot be verified still registers the
        // OP seat (non-destructive) — only the runtime credential is not issued, and the answer says so in one line.
        if (registered.exitCode !== 0 && role.kind === 'outsider' && request.seat === 'OP' && request.runtime !== undefined) {
          const plain = guard.seatSet({ op: 'seat-set', seat: 'OP' });
          if (plain.exitCode === 0) {
            noteOpRegistration(dirname(elsSocketPath(stateRoot)), stateRoot, undefined, 'OP registered (els seat set OP · local operator)');
            return { exitCode: 0, message: `els seat: OP registered (runtime credential not issued: ${registered.message})` };
          }
        }
        // ELS-BATON-AUTO-ON-RESTART: an explicit OP registration also ends an automatic hand.
        if (registered.exitCode === 0 && request.seat === 'OP')
          noteOpRegistration(dirname(elsSocketPath(stateRoot)), stateRoot, undefined, 'OP registered (els seat set OP)');
        return registered;
      }).catch((): ElsResult => ({ exitCode: 1, message: 'els seat set: cannot verify the live pane' })).then(answer);
      return;
    }
    // The pane spawned by this `new` inherits the requester's role (JUD #39057 ⓒ1②) — as a direct argument (JUD #39071), no queue.
    const spawnParent = request.op === 'new' && guard ? spawnParentOf(role) : undefined;
    // The server owner's registered OP role is not a pane credential (its provenance is server-owned).
    const paneSeat = !isServerOwnerRole(role) ? (role.kind === 'op' ? 'OP' : role.kind === 'hand' ? role.seat : undefined) : undefined;
    if (request.op === 'focus-empty') {
      if (!isServerOwnerRole(role) || effectiveToolDoor || typeof request.ws !== 'string') { answer({ exitCode: 1, message: 'els: focus requires owner' }); return; }
      void ready.then(core => { if (!core) return answer({ exitCode: 1, message: 'els: the server is stopping' }); core.rememberEmptyWorkspace(request.ws); answer({ exitCode: 0, message: 'focus recorded' }); });
      return;
    }
    // ELS-DESKTOP-SIDETAB-SUBSCRIBE: read-only push of the list on this connection (never reaches dispatch).
    if (request.op === 'subscribe') {
      if (effectiveToolDoor || paneSeat !== undefined) { answer({ exitCode: 1, message: 'els: subscribe is unavailable to pane or tool callers' }); return; }
      void ready.then((core) => { if (core) serveSubscribe(core, socket); else answer({ exitCode: 1, message: 'els: the server is stopping' }); });
      return;
    }
    // ELS-ZAXIS: the overlay stack, pushed on this connection (never reaches dispatch). Not on the tool socket.
    if (request.op === 'where' || request.op === 'side-panel') {
      if (!attachState.clientLayouts || (request.op === 'side-panel' && effectiveToolDoor && effectiveRole.kind === 'outsider')) {
        answer({ exitCode: 1, message: 'els: screen control is unavailable to this caller' });
        return;
      }
      if (request.op === 'where') answer(attachState.clientLayouts.where());
      else void Promise.resolve(attachState.clientLayouts.side(request.command, socket)).then(answer);
      return;
    }
    if (request.op === 'overlay-watch') {
      if (effectiveToolDoor) { answer({ exitCode: 1, message: 'els: overlay-watch is unavailable to tool callers' }); return; }
      void ready.then((core) => {
        const registry = core ? overlaysOf.get(core) : undefined;
        if (!registry) { answer({ exitCode: 1, message: 'els: the server is stopping' }); return; }
        if (closed || ending || socket.destroyed) return;
        if (typeof request.viewerId === 'string' && request.viewerId) attachLine = attachState.clientLayouts?.connect(socket);
        serveOverlayWatch(registry, socket, request.viewerId);
      });
      return;
    }
    if (request.op === 'attach') {
      // Lines can arrive in the same chunk as the attach line, before `ready` resolves: keep them, never drop them.
      attachLine = bufferEarly;
      void ready.then((core) => {
        if (!core) { answer({ exitCode: 1, message: 'els: the server is stopping' }); return; }
        if (paneSeat !== undefined) {
          const id = core.paneExists(request.pane);
          const callerPane = role.kind === 'hand' || (role.kind === 'op' && !isServerOwnerRole(role)) ? role.pane : undefined;
          if (!id || (id !== callerPane && (paneSeat === 'unknown' || !loadJournal(elsJournalPath(stateRoot)).panes.some(p => p.id === id && p.ownerSeat === paneSeat)))) {
            answer({ exitCode: 1, message: 'els: attach denied — target is not owned by caller seat' });
            return;
          }
        }
        if (closed || ending || socket.destroyed) return;
        serveAttach(core, socket, request, { onLine: (handler) => {
          const queued = earlyLines.splice(0);
          earlyChars = 0;
          for (const early of queued) handler(early);
          attachLine = handler;
        } }, attachState, sendAuditDir, guard ? (message) => guard.authorize(role, { ...message, pane: request.pane } as ElsRequest) : undefined,
          isServerOwnerRole(role) && !effectiveToolDoor);
      });
      return;
    }
    if (request.op === 'popup-terminal') {
      void ready.then(async (core): Promise<ElsResult> => {
        if (!core) return { exitCode: 1, message: 'Terminal server is stopping.' };
        const pane = typeof request.pane === 'string' ? popupPaneId(core, request.pane, elsHostName()) : undefined;
        if (!pane) return { exitCode: 1, message: 'Popup terminal not found.' };
        const stateDir = dirname(elsSocketPath(stateRoot));
        const seat = effectiveRole.kind === 'hand' || effectiveRole.kind === 'peer' ? effectiveRole.seat
          : effectiveRole.kind === 'op' && !isServerOwnerRole(effectiveRole) ? 'OP' : undefined;
        const callerPane = 'pane' in effectiveRole && !isServerOwnerRole(effectiveRole) ? effectiveRole.pane : undefined;
        if (request.action === 'close' && (effectiveToolDoor || seat !== undefined)) {
          const close = { op: 'close', pane, confirmed: true } as const;
          const verdict = guard?.authorize(effectiveRole, close);
          if (!verdict?.allow) return { exitCode: 1, message: verdict?.reason ?? 'Popup terminal close denied.' };
          const result = await dispatch(core, close, undefined, stateRoot, uid, pid, seatLookup, baseline, firstSeat,
            sendAuditDir, effectiveToolDoor, false, seat, callerPane);
          if (result.exitCode === 0) hidePopup(core, pane);
          return result;
        }
        const principal = { id: callerPane && effectiveRole.kind !== 'peer' ? `els-pane:${callerPane}` : `local:${uid ?? 'unknown'}`,
          kind: seat ? 'eln' as const : 'cli' as const, callerSeat: seat, callerPane };
        const native = !!issued || runtimeRegistry?.isDescendant(pid, uid, runtimeBaseline) === true;
        const policy = native && request.action === 'send' && request.enter ? loadSideShellPolicy() : undefined;
        return operatePopupTerminal(core, request, {
          host: elsHostName(), stateDir, owner: isServerOwnerRole(effectiveRole) && !effectiveToolDoor,
          principal,
          ...(policy ? { native: {
            classify: text => classifySideShellLine(text, policy.ask),
            ask: async (targetPane, text, reason) => {
              const ask = popupCommandApproval(core, stateRoot, targetPane, callerPane, policy);
              return await ask({ principal, from: principal.id, action: 'do',
                target: { pane: targetPane, workspace: core.workspaceOf(targetPane)?.id ?? POPUP_WS, shell: true }, text, reason }) === 'approve';
            },
          } } : {}),
          rules: () => {
            if (socket.destroyed || (issued && !issued.current())) throw new Error('Actor binding is stale.');
            return pinAllowList(stateDir, journalControl(loadJournal(elsJournalPath(stateRoot))).resolve);
          },
          hide: target => hidePopup(core, target),
          focus: target => focusPreparedPopup(core, target, request.action === 'focus'),
        });
      }).catch((): ElsResult => ({ exitCode: 1, message: 'Could not complete the popup terminal request.' })).then(answer);
      return;
    }
    void ready
      .then((core) => {
        if (isCloseRequest(request)) closeTarget = snapshotClose(request, core);
        return core ? dispatch(core, request, spawnParent, stateRoot, uid, pid, seatLookup, baseline, firstSeat, sendAuditDir, effectiveToolDoor, false, paneSeat, role.kind === 'hand' || (role.kind === 'op' && !isServerOwnerRole(role)) ? role.pane : undefined, (denied, reason) => guard?.audit(denied, effectiveRole, reason, pid, claimedPid), claimedPid, issued?.current, issued && (effectiveRole.kind === 'hand' || effectiveRole.kind === 'peer' ? effectiveRole.seat : effectiveRole.kind === 'op' ? 'OP' : undefined), guard ? r => guard.authorize(effectiveRole, r) : undefined) : { exitCode: 1, message: 'els: the server is stopping' } as ElsResult;
      })
      .catch((error: unknown): ElsResult => ({ exitCode: 1, message: `els: ${error instanceof Error ? error.message : String(error)}` }))
      // ORG-CHANGE-ALWAYS-TO-OP (대표 11-30 «배치도 그렇고요 els»): one layout-audit line per successful layout request — who
      // moved / opened / closed what (ids only · fail-soft · src/els/layout-audit.ts)
      .then(async (result) => {
        if (LAYOUT_OPS.includes(request.op) && result.exitCode === 0) {
          const issuedSeat = issued && (effectiveRole.kind === 'hand' || effectiveRole.kind === 'peer' ? effectiveRole.seat : effectiveRole.kind === 'op' ? 'OP' : undefined);
          let actor = paneSeat ?? (issuedSeat || undefined);
          if (!actor) { try { actor = (await firstSeat())?.seat; } catch { actor = undefined; } }
          recordLayout(stateRoot, request, result, actor ?? (isServerOwnerRole(role) ? 'owner' : undefined));
        }
        return result;
      })
      .then(answer);
  };
  const handleLine = (line: string): void => {
    if (closed || ending || socket.destroyed || (handled && closeRequest)) return;
    if (line.length > MAX_REQUEST_CHARS) { answer({ exitCode: 2, message: 'els: request too large' }); return; }
    if (authPending) {
      deferredChars += line.length + 1; // Include newlines, so even empty lines consume the budget.
      if (deferredChars > MAX_REQUEST_CHARS || deferredLines.length >= MAX_PENDING_LINES) answer({ exitCode: 2, message: 'els: request too large' });
      else deferredLines.push(line);
      return;
    }
    if (rejectedPaneCredential || !paneRoleValid()) {
      handled = true;
      answer({ exitCode: 1, message: 'els: pane credential denied — socket peer is not a live descendant of that pane' });
      return;
    }
    if (attachLine) { attachLine(line); return; }
    if (handled) return;
    let request: ElsRequest;
    try { request = JSON.parse(line) as ElsRequest; }
    catch { handled = true; answer({ exitCode: 2, message: 'els: malformed request' }); return; }
    // Valid JSON that is not an object (null, 7, "x", [..]) has no `.op`: refuse this connection, never throw in the owner.
    if (!isRequestObject(request)) { handled = true; answer({ exitCode: 2, message: 'els: malformed request' }); return; }
    // Older servers refuse the new wire verb. Apply all normal close authorization to the exact target.
    if ((request as { op: string }).op === 'close-idle-duplicate') {
      const close = { ...request, op: 'close' } as Extract<ElsRequest, { op: 'close' }>;
      if (!close.duplicate || close.duplicate.target !== close.pane) { handled = true; answer({ exitCode: 2, message: 'Invalid duplicate' }); return; }
      request = close;
    }
    if (isCloseRequest(request)) closeRequest = request;
    // CLAUDE-OP-PROXY-IDENTITY — `proxyConfirmed` is set only here, from the kernel peer's ancestry (never a client field):
    // the verified CEO-proxy session closes a tab no seat owns without a person's prompt. The audit row ⊕ OP notice are
    // written by the close-tab authorization only when this flag is what allowed the close (recordProxyAction).
    if (request.op === 'lifecycle') {
      handled = true;
      if (!toolDoor || !localOperatorAllowed(uid, process.getuid?.()) || !attachState.lifecycle) {
        answer({ exitCode: 1, message: 'els: lifecycle requires the local control socket' });
        return;
      }
      try { answer(attachState.lifecycle(request, socket)); }
      catch { answer({ exitCode: 1, message: 'els: lifecycle check failed' }); }
      return;
    }
    if (attachState.stopping) { handled = true; answer({ exitCode: 1, message: 'els: the server is stopping' }); return; }
    if (attachState.clientActivity && (request.op === 'attach' || request.op === 'overlay-watch' || request.op === 'subscribe')) {
      attachState.clientActivity();
      socket.once('close', attachState.clientActivity);
    }
    if ('proxyConfirmed' in request) delete (request as { proxyConfirmed?: unknown }).proxyConfirmed;
    if (request.op === 'close-tab' && request.confirmed !== true && !toolDoor
      && proxyPeerVerified({ pid, expectStart: runtimeBaseline?.start, stateRoot })) {
      (request as { proxyConfirmed?: boolean }).proxyConfirmed = true;
    }
    const guard = guardRef.current;
    // OP #128880: holder-side nonce confirmation — pre-door by design (a holder holds no els role),
    // fail-closed without the live server's memory-only nonce. The peer pid is kernel-provided and the
    // holder start string binds the asker to the live holder generation (pid reuse fails closed).
    if (request.op === 'adopt-verify') {
      handled = true;
      const identity = readProcessIdentity(pid);
      const pidOk = typeof request.holderPid === 'number' && request.holderPid === pid;
      const startOk = request.holderStart === undefined || (identity !== undefined && identity.pid === pid && identity.start === request.holderStart);
      const nonce = typeof request.nonce === 'string' ? request.nonce : '';
      // 보안 HOLD 수리(OP #129232): exitCode 단독 신뢰 폐지 — 매 요청 새 challenge 에 대한 per-pane 입양
      // 비밀의 HMAC-SHA256 증명과 이 서버의 pid+시작시각을 함께 실어 담는다. 비밀을 모르는 가짜
      // els.sock 리스너(unlink+bind, 같은 UID)는 증명을 낼 수 없다 — 홀더가 답변자를 검증한다.
      const pane = typeof request.pane === 'string' ? request.pane : '';
      const challenge = typeof request.challenge === 'string' ? request.challenge : '';
      const secret = adoptSecret !== undefined && pane !== '' ? adoptSecret(pane) : undefined;
      const proof = secret !== undefined && challenge !== '' && nonce !== ''
        ? createHmac('sha256', secret).update(challenge + nonce + pane).digest('hex') : undefined;
      const ok = pidOk && startOk && pane !== '' && nonce !== '' && (adoptNonce?.() ?? '') === nonce && proof !== undefined;
      if (!ok) guard?.audit({ op: 'adopt-verify', pane, holderPid: typeof request.holderPid === 'number' ? request.holderPid : -1, nonce }, role, 'adopt-verify denied', pid, claimedPid);
      // proof 는 승인(ok)일 때만 실린다 — 거부 답에 증명을 실으면, 비밀을 아는 진짜 서버가 위조 nonce 를
      // 거부(exitCode 1)한 답에서조차 홀더가 증명을 맞춰버린다(이 파일 RED 196: 'f'×48 위조에 실 토큰).
      // 홀더는 exitCode:0 + proof 일치 + 커널 peer + 자기신고 정체를 모두 요구한다(holder.ts).
      answer({ exitCode: ok ? 0 : 1, message: ok ? 'adopt-verify: ok' : 'adopt-verify: denied',
        ...(ok && proof !== undefined ? { proof } : {}),
        ...(serverIdentity !== undefined ? { serverPid: serverIdentity.pid, serverStart: serverIdentity.start } : {}) });
      return;
    }
    // First line of a CLI connection: present the pane token inherited from the pane's env.
    if (request.op === 'auth') {
      if (authSeen) { handled = true; answer({ exitCode: 1, message: 'els: repeated auth denied' }); return; }
      authSeen = true;
      runtimeToken = typeof request.runtimeToken === 'string' ? request.runtimeToken : undefined;
      paneToken = typeof request.token === 'string' ? request.token : undefined;
      role = guard ? guard.classify(request) : { kind: 'outsider', note: 'no pane credential' };
      // ELS-CLAUDE-OP-MASTER: a connection that presented another seat's (non-OP) pane credential claims to be that pane —
      // it is never promoted to the master OP seat, whatever its ancestry (a proven pane keeps its pane role anyway).
      // ELS-CLAUDE-OP-PANE-PROOF: «non-OP» is the pane's listed seat (masterSeat), not the registry role a restart restored.
      claimedHandPane = role.kind === 'hand' ? role.pane : undefined;
      claimedPid = typeof request.pid === 'number' ? request.pid : undefined;
      // Never downgrade an explicitly invalid token to the unauthenticated human TTY path.
      // TRUST-RELAX (대표 11-23 ⊕ 12-01 11:0x): a same-uid caller whose pane token this server does not know (a restart, a
      // detached process that inherited the env) or cannot prove may continue as the local operator — the pane role is
      // never granted. Review MF1 (#41260 @7588cc): only when the caller is NOT a hand pane's process — a process under
      // another seat's pane keeps the old refusal (JUD #39096 ⓒ), so a hand cannot read or queue into other seats' panes
      // by presenting a fake token. Under an OP-seated pane (eln OP · Claude OP) or no pane at all = the operator.
      const sameUid = localOperatorAllowed(uid, process.getuid?.());
      const unknownToken = typeof request.token === 'string' && request.token.length > 0 && role.kind === 'outsider';
      if (unknownToken && !sameUid) {
        handled = true;
        // Audit only a fixed auth event, never the untrusted credential or other auth fields.
        guard?.audit({ op: 'auth' }, role, 'invalid credential', pid, claimedPid);
        // The answer travels on a connection whose client is awaiting the auth ack: it must keep
        // the `auth: ` ack shape (client.ts rejects any other first answer as malformed — the
        // 2026-11-22 «malformed answer from the els server» wake failures).
        answer({ exitCode: 1, message: 'auth: invalid credential' });
        return;
      }
      authPending = true;
      let rejectMessage: string | undefined;
      roleReady = ready.then(async core => {
        boundCore = core;
        const operatorFallbackAllowed = async (): Promise<boolean> => {
          if (!sameUid || !core) return false;
          const where = await ancestorPaneSeat(core);
          return !where.underPane || isOpFaceSeat(where.ancestorPaneSeat);
        };
        if (unknownToken) {
          if (await operatorFallbackAllowed()) {
            paneToken = undefined;
            operatorFallback = true;
            role = { kind: 'outsider', note: 'local operator (same uid) — pane credential not recognized' };
            auditOperator(sendAuditDir, { op: 'auth-fallback:unknown-pane-credential', uid, pid, result: 'local-operator' });
          } else {
            guard?.audit({ op: 'auth' }, role, 'invalid credential', pid, claimedPid);
            rejectedPaneCredential = true;
            rejectMessage = 'auth: invalid credential';
          }
        } else if (!paneRoleValid()) {
          if (await operatorFallbackAllowed()) {
            auditOperator(sendAuditDir, { op: 'auth-fallback:unprovable-pane-credential', uid, pid, result: 'local-operator' });
            paneToken = undefined;
            operatorFallback = true;
            role = { kind: 'outsider', note: 'local operator (same uid) — pane credential not provable from this process' };
          } else {
            rejectedPaneCredential = true;
            role = { kind: 'outsider', note: 'pane credential does not match socket peer' };
          }
        }
      }).catch(() => {
        rejectedPaneCredential = true;
        role = { kind: 'outsider', note: 'cannot verify socket peer' };
      }).then(() => {
        if (closed || ending || socket.destroyed) return;
        if (rejectedPaneCredential) { answer({ exitCode: 1, message: rejectMessage ?? `auth: ${role.kind}` }); return; }
        socket.write(`${JSON.stringify({ exitCode: 0, message: `auth: ${role.kind}` })}\n`);
        authPending = false;
        const pendingLines = deferredLines.splice(0);
        deferredChars = 0;
        for (const pending of pendingLines) handleLine(pending);
      });
      return;
    }
    // Local operator (CEO 11-24 «불필요한 보안 강화 금지»): a same-UID caller with no pane credential and no
    // provable ancestry (e.g. Claude OP outside els) may read, status and send. No key file, no parent check —
    // the kernel peer UID is the only gate, and every call leaves one audit line. Known human or pane ancestry,
    // registered runtimes and issued actors keep their existing doors (the line is replayed).
    if (!localOperatorJudged && !toolDoor && role.kind === 'outsider' && LOCAL_OPERATOR_OPS.includes(request.op)
      && localOperatorAllowed(uid, process.getuid?.())) {
      handled = true;
      void ready.then(async core => {
        const ancestry = core ? inspectReadAncestry(pid, baseline, core.shellPids(), { identity: readProcessIdentity }) : undefined;
        // An els pane process keeps the existing rule: it presents its own pane token (not added hardening).
        const paneProcess = core ? await resolveAncestorPane(pid, baseline, core.shellPids(), { identity: readProcessIdentity }) : undefined;
        // TRUST-RELAX: the operator fallback (a pane token it could not prove) reads like the local operator, pane ancestry or not.
        if (!core || (!operatorFallback && (ancestry?.kind !== 'unknown' || paneProcess)) || runtimeRegistry?.isDescendant(pid, uid, runtimeBaseline) === true || verifiedActor(pid, baseline)) {
          localOperatorJudged = true; handled = false;
          handleLine(line);
          return;
        }
        const pane = 'pane' in request && typeof request.pane === 'string' ? request.pane : undefined;
        const chars = request.op === 'send' && typeof request.text === 'string' ? request.text.length : undefined;
        const audit = (result: string): true => { auditOperator(sendAuditDir, { op: request.op, ...(pane ? { pane } : {}), uid, pid, ...(chars !== undefined ? { chars } : {}), result }); return true; };
        if (request.op !== 'send') { audit('allowed'); serveTail(request, guard); return; }
        if (!pane || typeof request.text !== 'string') { audit('denied'); answer({ exitCode: 2, message: 'els: send needs a pane and text' }); return; }
        // ELS-NO-ENTER-SENDS-ENTER (대표 12-10): `send` is text only (`els send --no-enter` · `pane send-text`) — this door
        // turned it into a `do` (Enter + «⇢ from» mark). Only an explicit whole line (`line: true` — the `do` fallback, a
        // fleet steer) is queued with Enter; a pane mid-turn gets that line on its next turn.
        const result = request.line === true
          ? await core.do(pane, request.text, `local-operator:${uid}:${pid}`, audit)
          : await core.send(pane, request.text);
        audit(result.exitCode === 0 ? 'accepted' : 'failed');
        answer(result);
      }).catch(() => answer({ exitCode: 1, message: 'els: local operator request failed' }));
      return;
    }
    // JUD #39096 ⓒ (OP #106663): `attach` 는 이제 문 판정을 통과한다 — mutating op 의 하나로
    // 판정되고, 그 뒤의 input/resize 줄도 같은 판정을 받는다 (serveAttach judge).
    // A pane descendant cannot regain the human read path by omitting its pane credential.
    // Only positively verified human ancestry may use the uncredentialed read path.
    if (operatorFallback && operatorFallbackRefusal(request.op) && (request.op === 'attach' || request.op === 'eln-attach' || request.op === 'side-shell' || request.op === 'eln-input')) {
      handled = true;
      auditOperator(sendAuditDir, { op: request.op, uid, pid, result: 'refused: operator fallback' });
      answer({ exitCode: 1, message: operatorFallbackRefusal(request.op)! });
      return;
    }
    if (!toolDoor && role.kind === 'outsider' && (request.op === 'read' || request.op === 'tile-frame' || request.op === 'status' || request.op === 'grep' || request.op === 'attach')) {
      handled = true;
      if (request.op === 'attach') attachLine = bufferEarly;
      void ready.then(async core => {
        if (!core) { answer({ exitCode: 1, message: 'els: server not ready' }); return; }
        const ancestry = inspectReadAncestry(pid, baseline, core.shellPids(), { identity: readProcessIdentity });
        if (ancestry.kind === 'pane' && !operatorFallback) {
          guard?.audit(request, role, 'pane process without pane credential', pid, claimedPid);
          answer({ exitCode: 1, message: `els: ${request.op} denied — pane credential required` });
          return;
        }
        if (ancestry.kind === 'unknown') {
          answer({ exitCode: 1, message: 'els: 신원 확인 불가 — 사람 화면은 els 사이드에서·자리는 자격 경로로' });
          return;
        }
        serveTail(request, guard);
      }).catch(() => answer({ exitCode: 1, message: 'els: 신원 확인 불가 — 사람 화면은 els 사이드에서·자리는 자격 경로로' }));
      return;
    }
    // Dedicated issuance door: only the live peer/pane identity, never an owner file or request label.
    if (request.op === 'baton') {
      handled = true;
      void Promise.all([roleReady, ready]).then(async ([, core]): Promise<ElsResult> => {
        const lease = batonLeases.get(dirname(elsSocketPath(stateRoot)));
        if (!core || !guard || !lease || !paneRoleValid()) return { exitCode: 1, message: 'els baton: server or identity unavailable' };
        if (request.action === 'status') return { exitCode: 0, message: JSON.stringify(lease.active()) };
        const peer = uid !== undefined && pid !== undefined ? await seatLookup(pid, baseline) : undefined;
        // #39875 local operator (same host + same OS user, no pane credential, not a pane/runtime process):
        // Claude OP's terminal may hand/take/return without a TTY and without an extra flag.
        const strictOperator = !peer && (role.kind === 'outsider' || isServerOwnerRole(role)) && !toolDoor
          && localOperatorAllowed(uid, process.getuid?.())
          && runtimeRegistry?.isDescendant(pid, uid, runtimeBaseline) !== true
          && !(await resolveAncestorPane(pid, baseline, core.shellPids(), { identity: readProcessIdentity }));
        // TRUST-RELAX (대표 12-01 11:0x): take / return give the authority back to OP — any same-uid local caller may do them
        // (eln OP's own runtime and Claude OP inside an els pane included). Handing the baton out (`hand`) keeps the strict door.
        const operator = strictOperator || ((request.action === 'take' || request.action === 'return')
          && localOperatorAllowed(uid, process.getuid?.()) && !(peer && !isOpFaceSeat(peer.seat) && request.action === 'take'));
        const master = await masterMemo;
        if (!paneRoleValid()) return { exitCode: 1, message: 'els baton: stale pane' };
        const issued = verifiedActor(pid, baseline);
        if (issued && !issued.current()) return { exitCode: 1, message: 'els baton: stale actor' };
        if (peer?.runtimeLive?.() === false) return { exitCode: 1, message: 'els baton: stale actor' };
        const automatic = request.action === 'auto-hand' || request.action === 'auto-return' || request.action === 'auto-skip';
        const credential = !isServerOwnerRole(role) && (role.kind === 'op' || role.kind === 'hand')
          ? { pane: role.pane, seat: role.kind === 'op' ? 'OP' : role.seat }
          : undefined;
        const identity = resolveBatonIdentity({ automatic, credential, peer, master });
        if (identity.kind === 'ambiguous') return { exitCode: 1, message: 'els baton: ambiguous identity' };
        const { seat } = identity;
        const actor: BatonActor = isOpFaceSeat(seat) ? { kind: 'op' } : seat ? { kind: 'seat', seat } : operator ? { kind: 'operator' } : { kind: 'other' };
        if (operator) auditOperator(sendAuditDir, { op: `baton-${request.action}`, uid, pid, result: 'allowed' });
        if (automatic) {
          // The restart runtime (update-all run by OP / RES-INFRA, or the local operator) drives the automatic baton.
          if (actor.kind !== 'op' && actor.kind !== 'operator' && !(actor.kind === 'seat' && actor.seat === 'RES-INFRA'))
            return { exitCode: 1, message: 'els baton: restart runtime (OP, RES-INFRA or local operator) required' };
          const elsDir = dirname(elsSocketPath(stateRoot));
          if (request.action === 'auto-skip') { batonAutoSkip(elsDir, stateRoot, request.reason ?? ''); return { exitCode: 0, message: JSON.stringify(lease.active()) }; }
          if (request.action === 'auto-return') {
            batonAutoReturn(elsDir, stateRoot, request.handoff ?? 'OP restart verified by the restart runtime');
            return { exitCode: 0, message: JSON.stringify(lease.active()) };
          }
          return batonAutoHand(elsDir, request.reason ?? '', (request.exclude ?? []).filter(n => Number.isSafeInteger(n) && n > 0), request.acting);
        }
        try {
          if (request.action === 'hand') lease.hand(actor, request.owner ?? '', request.acting ?? '', request.reason ?? '', request.ttlMs ?? 0);
          else if (request.action === 'take' || request.action === 'return') lease.end(request.action, actor, request.owner ?? '', request.handoff ?? '');
          else return { exitCode: 2, message: 'els baton: unknown action' };
          publishBatonSnapshot(dirname(elsSocketPath(stateRoot)), lease);
          return { exitCode: 0, message: JSON.stringify(lease.active()) };
        } catch (error) { return { exitCode: 1, message: `els baton: ${error instanceof Error ? error.message : String(error)}` }; }
      }).catch((): ElsResult => ({ exitCode: 1, message: 'els baton: identity verification failed' })).then(answer);
      return;
    }
    // ELS-SIDE-SHELL-PTY-LOOP PR2: the els owner view's y/n on a side-shell approval card — the server owner credential only
    // (a pane, a tool seat or a no-credential caller is refused): the same card the desktop/PWA row and Telegram answer.
    if (request.op === 'side-ask') {
      handled = true;
      void Promise.all([roleReady, ready]).then(([, core]) => {
        if (closed || ending || socket.destroyed) return;
        if (!core || toolDoor || !isServerOwnerRole(role)) {
          guard?.audit(request, role, 'side-ask requires the els owner view', pid, claimedPid);
          answer({ exitCode: 1, message: JSON.stringify({ ok: false, message: 'side shell approval: only the els owner view answers here' }) });
          return;
        }
        answer(answerSideAsk(core, stateRoot, request));
      }).catch(() => answer({ exitCode: 1, message: JSON.stringify({ ok: false, message: 'side shell approval: unable to verify the owner' }) }));
      return;
    }
    // JUD #39484 — this op issues authority: never peer promotion, never the mutating door.
    if (request.op === 'seat-bind') {
      handled = true;
      void Promise.all([roleReady, ready]).then(([, core]) => {
        if (closed || ending || socket.destroyed) return;
        if (!guard || !core || !actorBindings || toolDoor || runtimeRegistry?.isDescendant(pid, uid, runtimeBaseline) === true || !isServerOwnerRole(role)) {
          guard?.audit(request, role, 'seat-bind requires server owner', pid, claimedPid);
          answer({ exitCode: 1, message: 'els seat bind: server owner credential required' });
          return;
        }
        if (typeof request.pane !== 'string' || !request.pane.trim() || typeof request.seat !== 'string') {
          answer({ exitCode: 2, message: 'els seat bind: seat and pane required' });
          return;
        }
        answer(handleSeatBind(request, role, core, actorBindings, pid));
      }).catch(() => answer({ exitCode: 1, message: 'els seat bind: unable to verify owner' }));
      return;
    }
    // A pane may ask only the owner view currently showing that same verified pane to switch.
    // No credential, caller-supplied source pane, or view on a different pane can route this request.
    if (request.op === 'event') {
      handled = true;
      void Promise.all([roleReady, ready]).then(([, core]) => {
        if (!core || !paneRoleValid() || isServerOwnerRole(role) || (role.kind !== 'op' && role.kind !== 'hand') || request.pane !== role.pane)
          return { exitCode: 1, message: 'event: verified source pane required' } as ElsResult;
        const decoded = decodeEventLine(line);
        if (!decoded.ok) return { exitCode: 2, message: 'event: invalid frame' } as ElsResult;
        if (decoded.frame.event.kind === 'child') return dispatchChildEvent(core, role.pane, decoded.frame.event);
        return core.agentEvent(role.pane, decoded.frame);
      }).catch(() => ({ exitCode: 1, message: 'event: verification failed' } as ElsResult)).then(answer);
      return;
    }
    if (request.op === 'seat-focus') {
      handled = true;
      void Promise.all([roleReady, ready]).then(async ([, core]) => {
        if (!core || !paneRoleValid() || isServerOwnerRole(role) || (role.kind !== 'op' && role.kind !== 'hand'))
          return { exitCode: 1, message: 'els seat: verified source pane required' } as ElsResult;
        const target = typeof request.pane === 'string' ? core.paneExists(request.pane) : undefined;
        if (!target || !core.paneIsLive(target)) return { exitCode: 1, message: 'els seat: target pane is not live' } as ElsResult;
        const views = [...(attachState.focusViews?.get(role.pane) ?? [])].filter(view => !view.destroyed);
        if (views.length !== 1 || !attachState.focusPending)
          return { exitCode: 1, message: 'els seat: exactly one active owner view of this pane is required' } as ElsResult;
        const view = views[0]!;
        const id = randomBytes(16).toString('hex');
        const accepted = await new Promise<boolean>(resolve => {
          const timer = setTimeout(() => { attachState.focusPending?.delete(id); resolve(false); }, 3000);
          attachState.focusPending!.set(id, { socket: view, resolve: ok => { clearTimeout(timer); attachState.focusPending?.delete(id); resolve(ok); } });
          view.write(`${JSON.stringify({ type: 'focus', pane: target, id })}\n`);
        });
        return accepted ? { exitCode: 0, message: `els seat: focused ${target}` } as ElsResult
          : { exitCode: 1, message: 'els seat: view did not confirm focus; inspect tabs before retrying' } as ElsResult;
      }).catch((): ElsResult => ({ exitCode: 1, message: 'els seat: focus outcome unknown' })).then(answer);
      return;
    }
    // Central server-side door: every mutating op of every client is judged here.
    if (isMutating(request)) {
      // JUD must ⓒ2-② (OP #104711): fail-closed — a mutating request that arrives before the guard
      // exists is denied, never waved through. (run() only listens after the guard is ready; this is the backstop.)
      if (!guard) { handled = true; answer({ exitCode: 1, message: `els: ${request.op} denied — not ready (no guard)` }); return; }
      handled = true;
      // JUD #39096 ⓒ: the door verdict is asynchronous; lines arriving in the same chunk as the attach
      // request must be buffered immediately or `handled` drops them. serveTail replays them after the door.
      if (request.op === 'attach') attachLine = bufferEarly;
      // JUD #39096 must ⓑ (OP #105050·#105177): the door admits a «peer seat으로 확인된 OP/RES-INFRA»
      // caller as a principal («토큰 역할 ∨ peer seat», peer 판정 함수 결과, 자기신고 0). The role door
      // waits for the peer lookup to settle; the control 문 still makes the final adjudication.
      void Promise.all([roleReady, ready]).then(async ([, core]) => {
        if (closeRequest) closeCore = core;
        // `new` needs no peer authority (spawn stays open, JUD #39060 main behavior) — skip the lookup
        // so its count stays literal for the doors that do need it (op-input-socket: lookups === 2).
        if ((role.kind === 'outsider' || (role.kind === 'owner' && request.op !== 'seat-set' && request.op !== 'popup-terminal')) && pid !== undefined && request.op !== 'new') {
          const peer = await firstSeat();
          if (peer && uid !== undefined && (isOpFaceSeat(peer.seat) || peer.seat === 'RES-INFRA' || isActingSeat(dirname(elsSocketPath(stateRoot)), peer.seat))) {
            // OWNER-STAYS-OWNER (대표 12-06 16:03): since the CLAUDE-OP control-allow rule (15:3x) every same-uid caller proves
            // «OP seat» — the person's owner terminal was lifted to a peer and lost the owner lane: Shift+Enter, wheel/drag
            // reports and ⌘V paste markers were refused as machine control bytes. The lifted role keeps the owner standing.
            const lifted: ServerRole = { kind: 'peer', pid, pane: peer.pane, seat: peer.seat, uid };
            carryServerOwner(role, lifted);
            role = lifted;
          }
          else {
            // JUD #39096 must ⓒ (OP #106966·#107197): 무토큰 연결의 프로세스 조상에 els pane 셸이 있으면
            // 그것은 사람이 아니라 pane 프로세스(손)다 — 사람 전용 outsider 허용에서 제외하고 거부한다.
            // TRUST-RELAX: the operator fallback already presented its token (it could not be proven) — not asked again.
            const ancestor = core && role.kind === 'outsider' && !operatorFallback && pid !== undefined ? await resolveAncestorPane(pid, baseline, core.shellPids(), { identity: readProcessIdentity }) : undefined;
            if (ancestor) {
              if (!closeRequest) guard.audit(request, role, `els pane process (pane ${ancestor.pane}) without pane token`, pid, claimedPid);
              answer({ exitCode: 1, message: `els: ${request.op} denied — caller is an els pane process (pane ${ancestor.pane}); present the pane token` });
              return;
            }
            // JUD #39096 ⓒ: 토큰 없이 연결했지만 pane 자손인 호출자 = env 를 벗겨낸 pane 프로세스다 (맨 터미널의
            // 사람이 아니다) — attach 를 거부한다; pane 프로세스는 자기 pane 토큰을 제시해야 한다.
            if (peer && request.op === 'attach' && !operatorFallback) {
              guard.audit(request, role, `pane-descended caller (seat ${peer.seat}) without pane token`, pid, claimedPid);
              answer({ exitCode: 1, message: `els: attach denied — caller is a pane process (seat ${peer.seat}); present the pane token` });
              return;
            }
          }
        }
        // TRUST-RELAX: the operator fallback is refused only the destructive / raw-typing ops (one recovery line).
        // ELS-CLAUDE-OP-MASTER ⊕ ELS-CLAUDE-OP-PANE-PROOF: the verified Claude OP session (proxy grant, recognised session,
        // or explicit control-allow CLAUDE-OP principal) is not the fallback any more — close-tab / close / input / rename
        // all pass with OP parity (the OP tab itself still demands confirmed:true in authorizeRequest).
        const isClaudeOpMaster = role.kind === 'peer' && role.seat === 'OP' && role.pane.startsWith(CLAUDE_OP_MASTER_PANE_PREFIX);
        if (request.op === 'close-tab' && request.confirmed !== true && !toolDoor && isClaudeOpMaster) {
          (request as { proxyConfirmed?: boolean }).proxyConfirmed = true;
        }
        const fallbackRefusal = operatorFallback && !isClaudeOpMaster ? operatorFallbackRefusal(request.op) : undefined;
        if (fallbackRefusal) {
          if (!closeRequest) auditOperator(sendAuditDir, { op: request.op, uid, pid, result: 'refused: operator fallback' });
          answer({ exitCode: 1, message: fallbackRefusal });
          return;
        }
        // JUD #39096 must ⓒ (OP #107371): a no-token connection cannot type —
        // input-line is denied by default (fail-closed); a human types with the owner token,
        // a pane process with its pane token, a peer seat via ledger-verified promotion.
        if (role.kind === 'outsider' && request.op === 'input-line') {
          guard.audit(request, role, 'no-token typing denied (owner token required)', pid, claimedPid);
          answer({ exitCode: 1, message: 'els: input-line denied — present the owner token' });
          return;
        }
        const issued = verifiedActor(pid, baseline);
        const authorizationRole = issued?.role ?? role;
        if (closeRequest) closeRole = authorizationRole;
        if (issued && !issued.current()) {
          if (!closeRequest) guard.audit(request, authorizationRole, 'els: denied — actor binding is stale', pid, claimedPid);
          answer({ exitCode: 1, message: 'els: denied — actor binding is stale' });
          return;
        }
        const verdict = guard.authorize(authorizationRole, request);
        if (!verdict.allow) {
          if (!closeRequest) guard.audit(request, authorizationRole, verdict.reason ?? 'denied', pid, claimedPid);
          answer({ exitCode: 1, message: verdict.reason ?? 'els: denied' });
          return;
        }
        serveTail(verdict.verifiedRequest ?? request, guard, issued);
      }).catch((error: unknown) => answer({ exitCode: 1, message: `els: ${error instanceof Error ? error.message : String(error)}` }));
      return;
    }
    handled = true;
    serveTail(request, guard);
  };
  const lines = createLineDecoder(handleLine);
  socket.on('data', (chunk: Buffer) => {
    lines.push(chunk);
    if (closed || ending) return;
    if ((authPending && deferredChars + lines.pending() > MAX_REQUEST_CHARS) ||
        (attachLine && earlyChars + lines.pending() > MAX_REQUEST_CHARS) ||
        (!handled && lines.pending() > MAX_REQUEST_CHARS)) {
      handled = true; answer({ exitCode: 2, message: 'els: request too large' });
    }
  });
  socket.on('close', () => { closed = true; deferredLines.length = 0; earlyLines.length = 0; });
  socket.on('error', () => { /* the client went away; its request may still finish */ });
}

/** Pane PTYs live in outside holder processes (D1a): src/els/holder.ts holderPty is the default spawn; the
 *  registry-owned registryPty of the old contract is gone — a server stop now releases the panes instead of killing them. */
import { AUTH_OWNER_TOKEN_ENV, AUTH_PANE_TOKEN_ENV, authorizeRequest, carryServerOwner, closeAuditActor, coordinatorAuthority, coordinatorGrant, coordinatorTabScope, type CoordinatorGrant, type FederationJournal, denialAuditLine, hqObserver, hqReadObserver, hqTypingRequest, isMutating, isServerOwnerRole, PaneRegistry, resolveTabCloseScope, rulesLoader, spawnParentOf, type ServerRole, type SpawnParent } from './server-auth.js';
import { archiveExitedPane } from './exited-archive.js';
import { isOpFaceSeat } from '../seat/director-seat.js';

// The map is populated only after this server owns both sockets; snapshots never confer authority.
const batonLeases = new Map<string, BatonLease>();
function publishBatonSnapshot(dir: string, lease: BatonLease): void {
  // Display-only; readers cannot use this file as a credential. Failure never changes the lease.
  try {
    const path = join(dir, 'baton.json');
    const tmp = `${path}.${randomBytes(12).toString('hex')}.tmp`;
    try { writeFileSync(tmp, `${JSON.stringify(lease.active())}\n`, { mode: 0o600, flag: 'wx' }); renameSync(tmp, path); }
    finally { try { unlinkSync(tmp); } catch { /* renamed */ } }
  } catch { /* display snapshot unavailable */ }
}
function isActingSeat(elsDir: string, seat: string | undefined): boolean {
  return !!seat && batonLeases.get(elsDir)?.active()?.acting === seat;
}

// ELS-BATON-AUTO-ON-RESTART (대표 11-24 04:4x «바톤 자동으로»): the runtime hands the OP lease to the acting seat
// right before OP stops and takes it back when the new OP pane registers. Observation = baton-audit.jsonl
// (auto-hand · auto-return · auto-extend) and one `els.baton …` stderr line per transition.
/** PIDs that reported a build from the OP seat pane — an automatic hand excludes them, so only a NEW OP returns it. */
const opReporters = new Map<string, number[]>();
const autoExcluded = new Map<string, Set<number>>();
function batonLog(line: string): void { try { process.stderr.write(`els.baton ${line}\n`); } catch { /* observation is best effort */ } }
function batonAutoHand(elsDir: string, reason: string, exclude: readonly number[], acting?: string): ElsResult {
  const lease = batonLeases.get(elsDir);
  if (!lease) return { exitCode: 1, message: 'els baton: server unavailable' };
  try {
    const { baton, handed } = lease.autoHand(reason, acting);
    if (handed) autoExcluded.set(elsDir, new Set([...(opReporters.get(elsDir) ?? []), ...exclude]));
    else for (const pid of exclude) autoExcluded.get(elsDir)?.add(pid);
    publishBatonSnapshot(elsDir, lease);
    batonLog(`auto-hand${handed ? '' : ' (kept)'} acting=${baton.acting} reason=${JSON.stringify(baton.reason)} expires=${baton.expiresAt}`);
    return { exitCode: 0, message: JSON.stringify(baton) };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    batonLog(`auto-hand refused reason=${JSON.stringify(message)}`);
    return { exitCode: 1, message: `els baton: ${message}` };
  }
}
/** Mail to OP during the gap is not moved: it stays unread in OP's durable box and the new OP pane gets it — the memo counts it. */
function batonAutoReturn(elsDir: string, stateRoot: string, source: string): boolean {
  const lease = batonLeases.get(elsDir);
  const auto = lease?.autoState();
  const baton = lease?.active();
  if (!lease || !auto || !baton) return false;
  let unread: number | null = null;
  try { unread = readUnreadCount('OP', join(stateRoot, 'msg', 'messages.db')); } catch { unread = null; }
  const memo = `auto-return · ${source} · ${baton.acting} held OP ${new Date(auto.since).toISOString()}..${new Date().toISOString()} for ${JSON.stringify(auto.reason)} · OP unread mail ${unread ?? 'unknown'} held for the new OP pane`;
  const returned = lease.autoReturn(memo);
  if (returned) {
    autoExcluded.delete(elsDir);
    publishBatonSnapshot(elsDir, lease);
    batonLog(`auto-return acting=${baton.acting} source=${JSON.stringify(source)} opUnread=${unread ?? 'unknown'}`);
  }
  return returned;
}
function noteOpRegistration(elsDir: string, stateRoot: string, pid: number | undefined, source: string): void {
  const excluded = autoExcluded.get(elsDir);
  if (pid === undefined || !excluded?.has(pid)) batonAutoReturn(elsDir, stateRoot, source);
  if (pid === undefined) return;
  const seen = opReporters.get(elsDir) ?? [];
  if (!seen.includes(pid)) { seen.push(pid); if (seen.length > 64) seen.shift(); opReporters.set(elsDir, seen); }
}
function batonAlertMail(stateRoot: string, to: string, body: string): void {
  try {
    const store = openMsgStore(join(stateRoot, 'msg', 'messages.db'));
    try { store.post({ from: 'OP', to, kind: 'alert', intent: 'alert', body }); } finally { store.close(); }
  } catch (error) { batonLog(`alert-mail failed reason=${JSON.stringify(error instanceof Error ? error.message : String(error))}`); }
}
function batonAutoSkip(elsDir: string, stateRoot: string, reason: string): void {
  const why = reason.replace(/[\r\n]+/g, ' ').trim().slice(0, 200) || 'acting-unhealthy';
  batonLog(`auto-hand skipped reason=${why}`);
  try { appendAuditLine(join(elsDir, 'baton-audit.jsonl'), `${JSON.stringify({ action: 'auto-hand-skipped', at: new Date().toISOString(), reason: why, actor: 'runtime' })}\n`, { mode: 0o600 }); } catch { /* audit best effort */ }
  batonAlertMail(stateRoot, 'OP', `🚨 [baton] OP restart skipped this wave — ${why}: the acting seat is not healthy, so OP was not stopped. Restart OP after the acting seat is back.`);
}
function batonTick(elsDir: string, stateRoot: string, lease: BatonLease, watch?: BatonWatch): void {
  let alert: BatonAlert | null = null;
  try { alert = lease.tick(); } catch { /* expiry already revoked */ }
  // BATON-RETURN-NOT-TIED-TO-UPDATE-ALL: the server returns the lease itself once OP is live on the desired build, and a missed
  // deadline is an incident that stays open until the lease is gone (the mail below stays a one-time heads-up).
  try { watch?.step(alert); } catch { /* the watch never breaks the tick */ }
  if (!alert) return;
  batonLog(`auto-return missed acting=${alert.acting} keeps lease until ${alert.expiresAt} reason=${JSON.stringify(alert.reason)}`);
  batonAlertMail(stateRoot, alert.acting, `🚨 [baton] the new OP pane did not register within 15m after ${JSON.stringify(alert.reason)} (since ${alert.since}). ${alert.acting} keeps the OP acting lease (extended to ${alert.expiresAt}). Check the OP pane (els list · els seat OP); the lease returns by itself when OP registers.`);
}
/** The last live OP-seat pane ended (crash, watchdog relaunch, `els seat OP` replacing it): hand before the gap opens. */
function batonOnPaneRelease(elsDir: string, journalPath: string, pane: string): void {
  try {
    const panes = loadJournal(journalPath).panes;
    if (!isOpFaceSeat(panes.find(p => p.id === pane)?.ownerSeat)) return;
    if (panes.some(p => p.id !== pane && isOpFaceSeat(p.ownerSeat) && p.state !== 'exited')) return;
    batonAutoHand(elsDir, `OP pane ${pane} exited`, []);
  } catch { /* a release hook never breaks exit recording */ }
}

/** The real process table: one `ps` run (pid, the terminal's foreground group, the command line). */
function psSnapshot(): Promise<string> {
  return new Promise((resolve) => {
    const { execFile } = require('node:child_process') as typeof import('node:child_process');
    execFile('ps', ['-A', '-o', 'pid=,tpgid=,args='], { timeout: 2_000, maxBuffer: 8 * 1024 * 1024 }, (error, stdout) => resolve(error ? '' : stdout));
  });
}

/** ELS-PANE-AGENT-DETECT: read every live pane's foreground (a failed `ps` changes nothing). */
export async function probeForegrounds(core: ElsCore, ps: () => Promise<string> = psSnapshot): Promise<string[]> {
  const startedAt = Date.now();
  const panes = core.shellPids();
  if (panes.length === 0) { const changed = core.setForegrounds(new Map()); sideShellProbed(core, startedAt); return changed; }
  const text = await ps();
  if (!text) return [];
  const table = parsePs(text);
  const next = new Map<string, Foreground>();
  for (const { pane, pid } of panes) { const fg = foregroundOf(pid, table); if (fg) next.set(pane, fg); }
  const changed = core.setForegrounds(next);
  sideShellProbed(core, startedAt);
  return changed;
}

function listen(server: Server, socketPath: string): Promise<NodeJS.ErrnoException | undefined> {
  return new Promise((resolve) => {
    const onError = (error: NodeJS.ErrnoException): void => { server.off('listening', onListening); resolve(error); };
    const onListening = (): void => { server.off('error', onError); resolve(undefined); };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(socketPath);
  });
}

export interface ElsServerOptions {
  readonly stateRoot?: string;
  readonly cliPopupAutofocus?: boolean;
  /** The CLI owns process exit. A caller embedding a server does not authorize a process signal. */
  readonly retireOrphan?: () => void;
  readonly launchWorktree?: string;
  readonly testUniverse?: boolean;
  /** BATON-RETURN-NOT-TIED-TO-UPDATE-ALL: where the server sees «OP live on the desired build» (pty manifest · DESIRED.json).
   *  Default = the live host only for the default state root; an isolated stateRoot (tests · sims) has no probe unless given. */
  readonly batonOpProbe?: { readonly rows: () => readonly import('./baton.js').OpRowProbe[]; readonly desired: () => string | undefined } | null;
  /** Clock seam of the child tabs for isolated tests (tab-after / close-delay / repaint period), never supplied by wire requests. */
  /** ELS-SIDECHAT: the sidechat model call (tests/sim inject a fake; default = the product LLM client, budget tier). */
  readonly sidechatStream?: SidechatStream;
  /** ELS-FILES-SSH: how the file browser reaches a remote host (tests/sim inject a fake; default = the person's ssh, BatchMode). */
  readonly filesRemoteRun?: RemoteRunner;
  readonly childTabs?: Pick<ChildTabsDeps, 'tabAfterMs' | 'closeDelayMs' | 'failedCloseDelayMs' | 'tickMs' | 'paneSize' | 'colorMode'>;
  /** Isolated Telegram transport for a product ELS boot test. */
  readonly ceoFetchImpl?: typeof fetch;
  /** Synthetic CEO SLA clock for an isolated product ELS boot test. */
  readonly ceoClock?: CeoClock;
  /** Dependency seam for isolated tests, never supplied by wire requests. */
  readonly seatLookup?: SeatLookup;
  /** Isolated peer credential and process lookup seams; never supplied by socket requests. */
  readonly peerCredDeps?: ElsPeerCredDeps;
  /** ELS-CLAUDE-OP-MASTER test seam: who is the verified Claude OP session (default: the live proof · none when seatLookup is injected or under bun test). */
  readonly claudeOpMasterPeer?: MasterPeerVerifier;
  readonly spawn?: (command: readonly string[], cwd: string, title: string, env: Readonly<Record<string, string>>) => ElsPty;
  /** The CLI child behind `els new` with `cli` (external boundary) — default spawns the real codex app-server / claude CLI. */
  readonly spawnCliWorker?: (engine: CliEngine, cwd: string) => CliWorkerSource;
  /** Open the read-only HTTP window for federated els (stage 2). */
  readonly http?: ElsHttpBind;
  /**
   * Open the /els/v1 API through the one control door (#38453 REVIEW must ①): the bind, the PAT store root and
   * the per-minute rate limit. Every request still walks authorize → classify → (HITL) → audit → execute.
   */
  readonly httpV1?: { readonly bind: ElsHttpBind; readonly patRoot: string; readonly rateLimitPerMinute?: number };
  readonly hostName?: string;
  /** Where a finished child's one result line goes. Default: `<state>/els/child-results.jsonl` (one JSON line each). */
  readonly notifyParent?: (ws: string, line: string) => void;
  /** ELS-PANE-AGENT-DETECT: the process table (`ps -A -o pid=,tpgid=,args=`); tests hand in text. */
  readonly ps?: () => Promise<string>;
  /** ELS-SIDE-SHELL-PTY-LOOP PR2: the mission work root · PATH lookup · secret store for the side shell (tests). */
  readonly sideShell?: SideShellSeams;
  /** Isolated shell adapter seam for observing side-shell and popup spawn commands without mutating process env/platform. */
  readonly shellDeps?: ShellAdapterDeps;
  /** Watch busy panes for stalls (mail + receipt). Overrides of the poller's own defaults for tests; `false` disables. */
  readonly stall?: StallAlertDeps | false;
  /** ELS-PTY-SNAPSHOT: per-pane raw byte disk cap (bytes; 0600 file under <state>/els/pty-bytes). */
  // 출처: 내부 문서 `DESKTOP-APP`
  readonly ptyBytesMaxBytes?: number;
  /** ELS-CODEX-SEAT-MAIL-WAKE: knock a non-eln seat pane when its mail goes unread (receipt per knock); `false` disables. */
  readonly mailWake?: MailWakeDeps | false;
  /** Clock seam for tests (ELS-TAB-STATE-BADGE: stalled is a time rule); the server uses Date.now. */
  readonly now?: () => number;
  /** Isolated test clock cadence; production reaps once a minute. */
  readonly reapIntervalMs?: number;
  /** ELS-SERVE-ORPHAN-EXIT: how often the bound sockets are checked to still exist (test seam; production 1s). */
  readonly socketGuardIntervalMs?: number;
  /** ELS-SERVER-EVENT-HUB-NO-DB-POLL — badge ledger path override for isolated tests; default is the server's own stateRoot ledger. */
  readonly mailBadgeLedgerPath?: string;
  /** JUD-B #132880 mustFix ① — badge compute seam: off-thread by default (base #39546 worker); tests inject a double. */
  readonly mailBadgeCompute?: MailBadgeCompute;
  /** ELS-POD-TAB: unified worker registry where Pod tabs register (defaults to a server-local registry). */
  readonly workerRegistry?: UnifiedWorkerRegistry;
  /** ELS-POD-TAB: optional nexus WorkerRegistryStore mirror for Pod tabs. */
  readonly workerRegistryMirror?: PodWorkerRegistryMirror;
  /** ELS-POD-TAB: owner stop handler (routes verified runIds to harness stop) fired when a Pod tab stops/closes. */
  readonly onPodStop?: PodTabStopHandler;
  /** ELS-WORKER-LEDGER-LIVE: the ONE worker registry (the nexus file) — `els serve` passes it, so every pty pane is a registry
   *  worker (spawn · state on change · reconcile on start · terminal sweep). Absent (tests · sims) = no registry write. */
  readonly workerLedger?: WorkerRegistryStore;
  /** ELS-LS-HQ-CACHE-1: remote-host probe for the worker-ledger reconcile (default = ssh BatchMode · tests inject). */
  readonly workerLedgerProbeHost?: (host: string) => Promise<HostProbeAnswer>;
  /** CAPSULE-VISIBLE-IN-ELS-TAB: custom spectator manager override for isolated tests. */
  readonly capsules?: CapsuleSpectatorManager;
  /** SHELL-WORKER-SESSION: session shell = 1 els tab = 1 Nexus worker bridge (wired when workerLedger or store is set; false disables). */
  readonly shellWorkerSession?: {
    readonly shellRegistry?: ShellRegistry;
    readonly store?: WorkerRegistryStore;
    readonly ws?: string;
    readonly cwd?: string;
    readonly owner?: string | null;
    readonly bindOnRegister?: 'all' | 'explicit';
  } | false;
}

/** OP #128343(OP 승인 #128469): 입양 pane 의 workspace 이름 — 저널 tabId → workspaceId → name(재기동 전 서버가 적은 값). */
function adoptedWorkspaceName(journalPath: string, tabId: string): string {
  try {
    const journal = loadJournal(journalPath);
    const workspaceId = journal.tabs.find((tab) => tab.id === tabId)?.workspaceId;
    return journal.workspaces.find((ws) => ws.id === workspaceId)?.name ?? '';
  } catch { return ''; }
}

/** Become the owner, then load the journal. Resolves to the running server, or to a refusal.
 *  `lost` resolves (after this owner has closed itself) when a bound socket disappears at runtime —
 *  a Unix socket file can be removed without any event reaching this process, so without the guard
 *  a serve that lost its socket lingered forever with every pane holder still attached. */
export async function startElsServer(options: ElsServerOptions = {}): Promise<{ server: Server; core: ElsCore; close: () => Promise<void>; lost: Promise<string>; workerRegistry: UnifiedWorkerRegistry; openCliWorker: OpenCliWorker; capsules: CapsuleSpectatorManager; shellWorkerSession?: ShellWorkerSessionBridge; httpV1?: Server } | ElsResult> {
  const stateRoot = options.stateRoot ?? elanousStateRoot();
  serverBuildStamp();
  const lifecyclePolicy = options.retireOrphan ? loadElsLifecyclePolicy() : undefined;
  const socketPath = elsSocketPath(stateRoot);
  const toolSocketPath = elsToolSocketPath(stateRoot);
  const journalPath = elsJournalPath(stateRoot);
  const tooLong = elsSocketPathProblem(socketPath) ?? elsSocketPathProblem(toolSocketPath);
  if (tooLong) return { exitCode: 1, message: tooLong };
  mkdirSync(dirname(socketPath), { recursive: true, mode: 0o700 });
  chmodSync(dirname(socketPath), 0o700);

  let markReady: (core: ElsCore | undefined) => void = () => {};
  const ready = new Promise<ElsCore | undefined>((resolve) => { markReady = resolve; });
  const paneRegistry = new PaneRegistry();
  let ceoWiring: CeoChannelWiring | undefined;
  const owner = paneRegistry.registerOwner();
  process.env[AUTH_OWNER_TOKEN_ENV] = owner.token;
  const guardRef: { current: RequestGuard | undefined } = { current: undefined };
  // ELS-START-PERF: the login-shell capture starts now, beside the journal load, so the first new pane does not pay for it alone.
  if (!options.spawn) void warmLoginEnv();
  // D1a must-1: 이 서버의 attach 연결 원장(서버마다 하나 — 시험의 두 서버가 서로의 연결을 건드리지 않는다).
  const ptyBytes = createPtyByteStore({
    dir: ptyBytesDir(stateRoot),
    ...(options.ptyBytesMaxBytes !== undefined ? { maxBytes: options.ptyBytesMaxBytes } : {}),
  });
  const loopViews = createLoopViewVisibility(join(stateRoot, 'els', 'loop-view-visibility'),
    error => process.stderr.write(`els: loop view visibility: ${String(error)}\n`));
  const attachState: AttachState = { loopViews, clientLayouts: createClientLayouts(), sockets: new Set<Socket>(), focusViews: new Map(), focusPending: new Map(), ptyBytes, stopping: false };
  const lookup: SeatLookup = options.seatLookup ?? (async (pid, baseline) => {
    const core = await ready;
    if (!core) return undefined;
    const external = await resolvePeerSeatWithAnchor(pid, baseline);
    const internal = resolveElsPeerSeat(pid, baseline, () => core.seatBindings());
    // Distinct identities are ambiguous, never choose one by precedence.
    if (external && internal && (external.pane !== internal.pane || external.seat !== internal.seat)) return undefined;
    return external ?? internal;
  });
  const runtimeRegistry = new SeatRuntimeRegistry();
  let actorBindings: ActorBindings;
  // OP #128880: this serve generation's adoption nonce — memory only (never a file, never env): a holder
  // returns its pane token only when this process confirms the nonce back over els.sock.
  const generationNonce = randomBytes(24).toString('hex');
  // 보안 HOLD 수리(OP #129232): 이 세대의 per-pane 입양 비밀 원장(메모리만 — 재기동하면 잊는다)과
  // 이 서버 자신의 pid+시작시각(홀더가 adopt-verify 답변자를 검증할 기록값). 비밀은 오직 spawn env(신뢰
  // 경로 — PANE_TOKEN 을 실어 나르는 그 환경)과 재결속 핸드셰이크(adopt-renew, JUD #128534 신뢰 경로)
  // 로만 홀더에게 나간다 — 디스크·els.sock 경로로는 절대 못 나간다.
  const adoptionSecrets = new Map<string, string>();
  const serverStartStamp = (options.peerCredDeps?.processStartStamp ?? processStartStamp)(process.pid);
  const serverIdentity = serverStartStamp !== undefined ? { pid: process.pid, start: serverStartStamp } : undefined;
  // ELS-CLAUDE-OP-MASTER: an in-process test world (explicit seatLookup) gets no live Claude OP probe unless it passes one.
  // `bun test` (NODE_ENV=test) is a test world too: an in-process server never takes the test runner's own ancestry (a runner
  // started from a Claude OP session would otherwise be the master OP and pass every door it is testing).
  const masterPeer: MasterPeerVerifier | undefined = options.claudeOpMasterPeer
    ?? (options.seatLookup !== undefined || process.env.NODE_ENV === 'test' ? () => undefined : undefined);
  const server = createServer((socket) => serveConnection(ready, socket, stateRoot, lookup, guardRef, dirname(socketPath), attachState, false, runtimeRegistry, false, actorBindings, () => generationNonce, (pane) => adoptionSecrets.get(pane), serverIdentity, masterPeer, options.peerCredDeps));
  // Explicit seatLookup is an in-process test dependency, never provided by a socket request.
  const toolServer = createServer((socket) => serveConnection(ready, socket, stateRoot, lookup, guardRef, dirname(socketPath), attachState, true, runtimeRegistry, options.seatLookup !== undefined, actorBindings, () => generationNonce, (pane) => adoptionSecrets.get(pane), serverIdentity, undefined, options.peerCredDeps));
  // ELS-SERVE-EXIT-NOW (JUD-B #127564 ② · OP #127681): every open connection is remembered so a loss can
  // cut the ones that would otherwise hold `close()` forever — an idle client must not delay the end.
  const liveSockets = new Set<Socket>();
  const trackSockets = (listener: Server): void => { listener.on('connection', (socket: Socket) => { liveSockets.add(socket); socket.once('close', () => liveSockets.delete(socket)); }); };
  trackSockets(server);
  trackSockets(toolServer);

  // ELS-SERVER-EVENT-HUB-NO-DB-POLL (OP #127680 2단계): 배지 상태의 정본은 메모리 — 재계산은 원장 옆 이벤트
  // 파일의 완전한 새 줄이 올 때만(주기 DB 조회 0). JUD-B #132880 mustFix ①: compute 는 base #39546 Worker
  // (오프스레드)를 기본으로 — 이벤트 구동 갱신도 서버 스레드 위에서 돌지 않는다. judb-39675 ①: 허브의 유실 마커
  // 사건이 사이드카 유실을 후속 우편 0통·주기 타이머 0으로 회복한다(② 계산 중 이벤트는 dirty 보존).
  const mailBadgeLedgerPath = options.mailBadgeLedgerPath ?? join(stateRoot, 'msg', 'messages.db');
  const mailHub = createMailEventHub({ eventsPath: ledgerEventsPath(mailBadgeLedgerPath) });
  const mailBadgeState = createMailBadgeState({
    dbPath: mailBadgeLedgerPath,
    ...(options.mailBadgeCompute ? { compute: options.mailBadgeCompute } : {}),
  });
  mailBadgeState.attach(mailHub);
  mailHub.start();

  // ELS-SERVER-MAINLOOP-STARVATION (이 가지 한정): 배지 공급은 이제 이벤트형 상태(mailBadgeState)가
  // 단일 소스다 — 첫 착석 1회 계산 후 메모리, 재계산은 원장 옆 사이드카 줄이 올 때만. main의 Worker
  // 스냅샷 캐시(mailBadgeCache — 스냅샷마다 원장 읽기 예약)는 이벤트 허브가 대체하므로 여기서 뺀다.
  // JUD #39484 ③ — every pane release/replacement revokes its actor binding at once.
  // LOOP-VIEW-NO-GARBAGE: the boot-only orphan sweep (ELS-ORPHAN-SERVE-REAP) also runs a few seconds after any pane close —
  // event-driven (no timer while nothing closes), debounced, and blind to residue younger than a minute (a pane being born).
  let orphanSweepTimer: ReturnType<typeof setTimeout> | undefined;
  const scheduleOrphanSweep = (): void => {
    if (orphanSweepTimer) return;
    orphanSweepTimer = setTimeout(() => {
      orphanSweepTimer = undefined;
      try {
        const claimedPanes = new Set(loadJournal(journalPath).panes.map((pane) => pane.id));
        const reaped = sweepOrphanHolderResidue(stateRoot, (paneId) => claimedPanes.has(paneId), { minAgeMs: 60_000 });
        if (reaped) process.stderr.write(`els holder: orphan sweep after close reaped ${reaped} holder(s) no journal row claims\n`);
      } catch { /* fail-closed: an unreadable journal owns everything — nothing is reaped */ }
    }, 5_000);
    orphanSweepTimer.unref?.();
  };
  const releaseHook = { onPaneRelease: (pane: string) => { queueMicrotask(() => hidePopup(core, pane)); actorBindings?.revoke(pane); batonOnPaneRelease(dirname(socketPath), journalPath, pane); } };
  const workerRegistry = options.workerRegistry ?? createUnifiedWorkerRegistry({
    ...(options.workerLedger ? { store: options.workerLedger, autoRegisterHosts: true } : {}),
    ...(options.now ? { now: () => new Date(options.now!()) } : {}),
  });
  // CLI-WORKER-ADAPTER-5: codex app-server · claude stream-json workers join this server's one registry as virtual tabs.
  // Ownership for teardown and the live tab handle (CLI-WORKER-SOCKET-COMMANDS) are tracked here; state and completion live in
  // the registry. An ended worker leaves its handle and only its pane id stays, so a late command answers «worker gone».
  const cliPanes = new Set<string>();
  const cliTabs = new Map<string, CliWorkerTab>();
  const cliGone = new Set<string>();
  const cliCompletion = workerRegistry.onCompletion(event => {
    if (event.kind !== 'cli') return;
    cliPanes.delete(event.workerId);
    if (cliTabs.delete(event.workerId)) cliGone.add(event.workerId);
  });
  let cliClosing = false;
  const openingCodexClients = new Set<Extract<Parameters<OpenCliWorker>[0], { engine: 'codex' }>['client']>();
  const openCliWorker: OpenCliWorker = async (opts) => {
    const adapters = await import('../agent-mission/cli-worker-session.js'); // loaded on first use, not at every server start
    if (cliClosing) throw new Error('ELS server is closing');
    let session: CliWorkerSession;
    if (opts.engine === 'codex') {
      openingCodexClients.add(opts.client);
      try { session = await adapters.openCodexWorkerSession(opts.client, { cwd: opts.cwd }); }
      catch (error) { await opts.client.close(); throw error; }
      finally { openingCodexClients.delete(opts.client); }
    } else session = adapters.openClaudeStreamWorkerSession(opts.io);
    if (cliClosing) { await session.close(); throw new Error('ELS server is closing'); }
    const tab = await openCliWorkerTab({ core, registry: workerRegistry, session, owner: opts.owner, ws: opts.ws, cwd: opts.cwd, title: opts.title, ...(opts.host !== undefined ? { host: opts.host } : {}) });
    if (tab.state() !== 'done' && tab.state() !== 'failed') {
      if (cliClosing) tab.stop('ELS server shutdown');
      else { cliPanes.add(tab.pane); cliTabs.set(tab.pane, tab); }
    }
    return tab;
  };
  // ELS-WORKER-LEDGER-LIVE: pane spawn/state → the nexus worker registry (a failed write never blocks a pane · stderr once per pane·op).
  const ledgerReporter = options.workerLedger
    ? createServeElsWorkerReporter(options.workerLedger, {
      ...(options.now ? { now: options.now } : {}),
      ...(options.workerLedgerProbeHost ? { probeHost: options.workerLedgerProbeHost } : {}),
      journalPaneIds: () => {
        // Abort late probes before touching a closed store. A failed read must never look like an empty journal.
        if (cliClosing) throw new Error('server closing');
        return new Set(loadJournal(journalPath).panes.map((pane) => pane.id));
      },
    })
    : undefined;
  // ELS-LS-HQ-CACHE-1: the ONE reconcile door of this server — startup and every reap tick go through the same reporter,
  // so an offline remote host cached on it is not probed again inside host_probe_ttl_ms and is probed again after it.
  let ledgerReconcileArmed = false;
  let ledgerReconcileInFlight = false;
  const reconcileWorkerLedger = (log: boolean): void => {
    if (!ledgerReporter || !ledgerReconcileArmed || ledgerReconcileInFlight) return;
    const skipped = (error: unknown): void => { process.stderr.write(`els worker-ledger: reconcile skipped: ${error instanceof Error ? error.message : String(error)}\n`); };
    ledgerReconcileInFlight = true;
    try {
      void Promise.resolve(ledgerReporter.reconcile(livePaneFacts(loadJournal(journalPath)))).then((r) => {
        if (log) process.stderr.write(`els worker-ledger: reconcile registered ${r.registered} · closed ${r.closed} · swept ${r.swept} · refused ${r.refused}\n`);
      }, skipped).finally(() => { ledgerReconcileInFlight = false; });
    } catch (error) { ledgerReconcileInFlight = false; skipped(error); }
  };
  const ledgerErrorsSeen = new Set<string>();
  const ledgerDeps = ledgerReporter ? {
    workerReporter: ledgerReporter,
    onWorkerReportError: (op: 'spawn' | 'state', paneId: string, error: Error): void => {
      const key = `${op}:${paneId}`;
      if (ledgerErrorsSeen.has(key)) return;
      ledgerErrorsSeen.add(key);
      process.stderr.write(`els worker-ledger: ${op} ${paneId} not written: ${error.message}\n`);
    },
  } : {};
  const core: ElsCore = createElsCore({ ...releaseHook, ...ledgerDeps, ...(options.now ? { now: options.now } : {}), workerRegistry, ...(options.workerRegistryMirror ? { workerRegistryMirror: options.workerRegistryMirror } : {}), ...(options.onPodStop ? { onPodStop: options.onPodStop } : {}),
    onVirtualClosed: (paneId) => {
      if (cliPanes.has(paneId)) workerRegistry.stop(paneId, 'ELS tab closed');
      childTabsOf.get(core)?.closed(paneId); capsulesOf.get(core)?.onVirtualPaneClosed(paneId);
    },
    load: () => loadJournal(journalPath), save: (journal) => saveJournal(journalPath, journal),
    archiveExited: (pane) => { archiveExitedPane(stateRoot, pane); },
    holderStillLive: (paneId) => holderStillLive(stateRoot, paneId),
    // D1a: pane PTYs live in outside holders — the default, no option flag. A restart adopts them back (reattachHolder).
    // JUD #39096/#39053: registerSpawn 발급 pane 토큰·부모 역할 기록을 홀더 스폰 위에 얹는다.
    // OP #104178 ① — the parent role comes in as a direct argument (JUD #39071), so the token is
    // minted before the PTY call: a spawn that throws must not leave the minted token behind.
    spawn: (command, cwd, title, env, parent, contractEnv) => {
      // Only the authenticated OP parent spawning its OP seat tab receives this tab's secret.
      // Load seat boot only for that spawn; CLI help must not pull in its classic dashboard dependency.
      const opTab = parent?.kind === 'op' &&
        (require('../seat/seat-boot-preamble.js') as typeof import('../seat/seat-boot-preamble.js'))
          .detectSeatTui(cwd, process.env.HOME ? { home: process.env.HOME } : {})?.seat;
      const pane = env.ELANOUS_ELS_PANE;
      const visibilityDir = pane && loopViewAgentOf(command) ? loopViews.register(pane) : undefined;
      const spawnEnv = paneRegistry.registerSpawn({ ...env, ELANOUS_ELS_SOCKET: socketPath, ELANOUS_STATE_DIR: stateRoot,
        ELANOUS_EVENT_SOCKET: socketPath, ELANOUS_EVENT_WS: env.ELANOUS_ELS_WS ?? '', ELANOUS_EVENT_PANE: env.ELANOUS_ELS_PANE ?? '',
        ...(visibilityDir ? { [LOOP_VIEW_VISIBILITY_DIR]: visibilityDir } : {}),
        ELANOUS_STATE_DIR_SOURCE: stateDirSourceForChild(stateRoot,
          { ...process.env, ...env, NODE_ENV: process.env.NODE_ENV ?? 'production' }),
        ...(opTab && isOpFaceSeat(opTab) ? ceoWiring?.envFor(opTab) : {}) }, cwd, parent);
      // 보안 HOLD 수리(OP #129232): 이 판의 입양 비밀을 스폰 시 뽑아 원장(메모리)에 두고, 홀더 스폰
      // env(신뢰 경로 — PANE_TOKEN 과 같은 길)로만 내려 보낸다. 주입된 options.spawn 테스트 경로에는
      // 실리지 않는다(pane 자식 env 로 비밀이 샐 수 있는 길). 스폰 실패 시 비밀도 회수한다.
      const adoptionPane = spawnEnv['ELANOUS_ELS_PANE'];
      const adoptionSecret = adoptionPane !== undefined && serverStartStamp !== undefined ? randomBytes(32).toString('hex') : undefined;
      if (adoptionPane !== undefined && adoptionSecret !== undefined) adoptionSecrets.set(adoptionPane, adoptionSecret);
      try {
        const pty = options.spawn !== undefined
          ? options.spawn(command, cwd, title, { ...contractEnv, ...spawnEnv })
          : holderPty(stateRoot)(command, cwd, title, {
            ...spawnEnv,
            ...(adoptionSecret !== undefined && serverStartStamp !== undefined ? {
              ELANOUS_ELS_ADOPTION_SECRET: adoptionSecret,
              ELANOUS_ELS_SERVER_PID: String(process.pid),
              ELANOUS_ELS_SERVER_START: serverStartStamp } : {}) }, contractEnv);
        paneRegistry.bindSpawn(spawnEnv[AUTH_PANE_TOKEN_ENV], () => pty.processBinding);
        return adoptionPane ? ptyBytes.wrapPty(adoptionPane, pty) : pty;
      } catch (error) {
        paneRegistry.forget(spawnEnv[AUTH_PANE_TOKEN_ENV]);
        if (adoptionPane !== undefined) {
          adoptionSecrets.delete(adoptionPane);
          loopViews.remove(adoptionPane);
        }
        throw error;
      }
    },
    reattach: (pane) => {
      // 보안 HOLD 수리(OP #129232): 재기동 세대는 이 판의 입양 비밀을 새로 뽑아 재결속 핸드셰이크
      // (adopt-renew — proof 는 이 홀더의 세대 nonce, JUD #128534 신뢰 경로)로 설치한다.
      const renewAdoptionSecret = serverStartStamp !== undefined ? randomBytes(32).toString('hex') : undefined;
      if (renewAdoptionSecret !== undefined) adoptionSecrets.set(pane.id, renewAdoptionSecret);
      const adopted = reattachHolder(stateRoot, pane.id, renewAdoptionSecret);
      if (!adopted) return undefined;
      if (loopViewAgentOf(pane.command)) loopViews.register(pane.id);
      // OP #128343(승인 #128469) P0 — 재기동 입양: 살아남은 홀더가 증명한 pane 토큰을 원장에 재등록한다.
      // 토큰은 홀더의 credential 답만(registerAdopted 가 회수·충돌 거부), 자리·workspace 는 저널
      // ownerSeat·tabId 로 복원한다. 비동기 — 입양은 즉시, 재등록은 홀더 응답 착지 때(시험은 until 로 기다린다).
      const workspace = adoptedWorkspaceName(journalPath, pane.tabId);
      void Promise.resolve(adopted.credential?.(generationNonce))
        .then((token) => { if (token) paneRegistry.registerAdopted(
          { token, pane: pane.id, workspace, role: isOpFaceSeat(pane.ownerSeat) ? 'op' : 'hand', seat: pane.ownerSeat },
          () => adopted.processBinding); })
        .catch(() => { /* 홀더가 답하지 못하면 입양만 유지되고 재등록은 없다 */ });
      // Holder may have produced output while the server was down: mark discontinuity so pre-restart
      // afterOffset reconnects explicitly resync (truncated=true) instead of pretending offsets are contiguous.
      ptyBytes.markDiscontinuity(pane.id, 'holder-reattach');
      return ptyBytes.wrapPty(pane.id, adopted);
    },
    // OP #128343(승인 #128469): 닫힌 pane 의 발급 토큰은 회수한다 — 남은 자손도 그 자격을 다시 쓰지 못한다.
    // OP #128343(승인 #128469) + 보안 HOLD 수리(OP #129232): 닫힌 판의 입양 비밀도 원장(메모리)에서 회수한다.
    onTabMoved: (panes, workspace) => paneRegistry.movePanes(panes, workspace),
    // LOOP-VIEW-NO-GARBAGE (대표 12-04 09:53): a close drops the journal row even when the holder never got the kill (its
    // connection was already lost → pty.kill() is a no-op), so the holder and its child lived on for a day with no row —
    // 22 loop views where 12 were wanted. Every close now schedules the orphan sweep the boot already runs (debounced).
    onPaneClosed: (paneId) => { hidePopup(core, paneId); paneRegistry.forgetPane(paneId); adoptionSecrets.delete(paneId); ptyBytes.remove(paneId); loopViews.remove(paneId); scheduleOrphanSweep(); },
    // D1b: a reboot-ended pane shows its saved screen instead of clearing to idle.
    restoreScreen: (paneId) => restoreScreenFromSnapshot(stateRoot, paneId),
    consumeScreenSnapshot: (paneId) => consumeScreenSnapshot(stateRoot, paneId),
    // ELS-SERVER-EVENT-HUB-NO-DB-POLL — 목록 배지는 메모리 상태만 읽는다(재계산은 허브 이벤트 때만).
    mailBadges: (seats) => mailBadgeState.badges(seats) });
  actorBindings = new ActorBindings(pane => core.paneProcessBinding(pane), processIdentity, () => core.shellPids());
  const resultsPath = join(dirname(socketPath), 'child-results.jsonl');
  const notifyParent = options.notifyParent ?? ((ws: string, line: string) => {
    // Bounded: past 256 KiB the file becomes `.1` (one older generation), so unread results cannot grow without limit.
    try { if (statSync(resultsPath).size > RESULTS_MAX_BYTES) renameSync(resultsPath, `${resultsPath}.1`); } catch { /* no file yet */ }
    appendFileSync(resultsPath, `${JSON.stringify({ at: new Date().toISOString(), ws, line })}\n`, { mode: 0o600 });
  });
  childTabsOf.set(core, createChildTabs({ core, notifyParent, paneSize: (pane) => core.paneSize(pane), ...(options.childTabs ?? {}) }));
  const capsules = options.capsules ?? createCapsuleSpectatorManager({ core, ...(options.workerLedger ? { store: options.workerLedger } : {}), ...(options.now ? { now: options.now } : {}) });
  capsulesOf.set(core, capsules);
  const cliGoneLine = 'els cli-worker: worker gone';
  cliWorkersOf.set(core, {
    async open({ engine, ...tab }) {
      try {
        const source = options.spawnCliWorker ? options.spawnCliWorker(engine, tab.cwd) : (await import('../agent-mission/cli-worker-session.js')).spawnCliWorkerSource(engine, tab.cwd);
        const opened = await openCliWorker({ ...tab, ...source });
        return { exitCode: 0, message: JSON.stringify({ pane: opened.pane, kind: 'cli', engine }) };
      } catch (error) {
        return { exitCode: 1, message: `els new: ${engine} worker did not start: ${error instanceof Error ? error.message : String(error)}` };
      }
    },
    owner: (pane) => cliTabs.get(pane)?.worker.owner,
    // Every refusal happens before the CLI session is touched: no side effect on a gone, unknown or questionless worker.
    async drive(request, from) {
      const tab = cliTabs.get(request.pane);
      if (!tab) return { exitCode: 1, message: cliGone.has(request.pane) ? cliGoneLine : `els cli-worker: ${request.pane} is not a CLI worker` };
      if (tab.state() === 'done' || tab.state() === 'failed') return { exitCode: 1, message: cliGoneLine };
      if (request.action === 'answer') {
        if (typeof request.allow !== 'boolean') return { exitCode: 2, message: 'els cli-worker: answer needs allow true or false' };
        if (tab.state() !== 'needs-approval') return { exitCode: 1, message: 'els cli-worker: no open question' };
        try { await tab.answer(request.allow); } catch { return { exitCode: 1, message: 'els cli-worker: no open question' }; }
        return { exitCode: 0, message: JSON.stringify({ ok: true, op: 'answer', pane: request.pane, allow: request.allow }) };
      }
      if (request.action !== 'send' && request.action !== 'steer') return { exitCode: 2, message: 'els cli-worker: action must be send, steer or answer' };
      if (typeof request.text !== 'string' || !request.text.trim()) return { exitCode: 2, message: `els cli-worker: ${request.action} needs text` };
      const receipt = await tab.deliver(request.action, { id: request.id || randomUUID(), from, to: request.pane, kind: 'request', priority: 'normal', body: request.text });
      if (receipt.ok) return { exitCode: 0, message: JSON.stringify(receipt) };
      return { exitCode: 1, message: receipt.code === 'terminal' ? cliGoneLine : `els cli-worker: ${request.action} refused (${receipt.code})` };
    },
  });
  // ELS-ZAXIS: the overlay registry — the Obsidian element's vault is the config key obsidian.vault (this universe's config).
  // ELS-SIDECHAT: the sidechat popup's session lives here (one per server, only while the popup is open).
  // ELS-SIDECHAT-SEARCH: the model may search the vault, the focused pane's folder and the web (read-only, bounded).
  const sidechat = createSidechatHub({ stream: options.sidechatStream ?? searchSidechatStream(productModelCall, () => sidechatToolDeps(core)), push: () => pushSidechat(overlaysOf.get(core)),
    panes: sidechatPanes(core, () => overlaysOf.get(core)?.stack().layers.filter((layer) => layer.kind === 'sidechat').at(-1)?.ownerWorkspace) });
  // ELS-TAKEOUT: memos under this els state folder · a toast (opened after the current apply returns) · a read-only tab.
  const takeout = { stateDir: dirname(journalPath),
    notify: (text: string, level: 'info' | 'success' | 'warning' | 'error') => { queueMicrotask(() => { overlaysOf.get(core)?.apply({ action: 'open', kind: 'toast', props: { text: text.slice(0, 190), level } }); }); },
    openTab: (file: string, title: string) => openViewerTab(core, file, title),
    // ELS-ATTACH: the Obsidian viewer's `a` — the result is a toast.
    attach: (path: string, source: string) => { void serveElnAttach(elnAttachDeps(core, dirname(journalPath)), { path, source }).then((result) => { const line = attachToast(result); overlaysOf.get(core)?.apply({ action: 'open', kind: 'toast', props: line }); }); } };
  // ELS-OBSIDIAN-EDIT: the Obsidian popup's note editor (one buffer per server; backups under <els state>/obsidian-backup).
  const vaultOf = (): string | undefined => { try { return (require('../user-config.js') as typeof import('../user-config.js')).getUserConfig().obsidian?.vault; } catch { return undefined; } };
  const noteEditor = createNoteEditor({ vault: vaultOf, backupDir: () => join(dirname(journalPath), 'obsidian-backup'), notify: takeout.notify });
  // ELS-MEMO: the memo popup's text — <els state>/memos/popup.md (debounced atomic writes, flushed when the popup closes).
  const memo = createMemoStore({ file: join(dirname(journalPath), 'memos', 'popup.md') });
  const tabHosts = createTabHostSync({ panes: () => loadJournal(journalPath).panes, newPane: (input) => core.newPane(input), close: (pane) => { core.close(pane); },
    cwd: process.env.HOME || dirname(journalPath) });
  // ELS-FILES-SSH: remote file browsing — one ssh call per folder/preview miss, a landed read re-hydrates the files layer.
  const files = createRemoteFiles({ run: options.filesRemoteRun ?? sshRunner(join(dirname(journalPath), 'ssh')),
    registered: () => loadHostRegistry(elsHostsPath(dirname(dirname(journalPath)))).hosts.filter((host) => host.attach || host.update).map((host) => host.name),
    onReady: () => { const registry = overlaysOf.get(core); const layer = registry?.stack().layers.find((one) => one.kind === 'files'); if (registry && layer) registry.apply({ action: 'update', id: layer.id, props: layer.props }); } });
  // ELS-POPUP-TERM: a term layer opened without a pane gets one HERE, in one step of the server's single thread (two viewers
  // or a tool and a viewer can never start two shells): the live els-popup pane is reused, else the person's $SHELL starts
  // in their home — a shell only, never a caller-chosen command.
  const popupPane = (): string | undefined => {
    try {
      const listed = JSON.parse(core.list().message) as { panes?: { pane?: string; workspace?: string; state?: string }[] };
      const live = listed.panes?.find((one) => one.workspace === POPUP_WS && one.state !== 'exited' && typeof one.pane === 'string');
      if (live?.pane) return live.pane;
      const made = core.newPane({ ws: POPUP_WS, cwd: homedir(), command: popupShellCommand(shellDepsOf.get(core)), title: 'popup' });
      return made.exitCode === 0 ? (JSON.parse(made.message) as { pane?: string }).pane : undefined;
    } catch { return undefined; }
  };
  overlaysOf.set(core, createOverlayRegistry({ dir: dirname(journalPath),
    cliPopupAutofocus: options.cliPopupAutofocus ?? popupLayoutPolicy().cliAutofocus, context: () => {
    try { return { sidechat, memo, noteEditor, ...takeout, popupPane, files, vault: (require('../user-config.js') as typeof import('../user-config.js')).getUserConfig().obsidian?.vault }; } catch { return { sidechat, memo, noteEditor, ...takeout, popupPane, files }; }
  },
  // ELS-ELEMENT-HOST: a layer in the tab frame is drawn by one host pane (`side element host <kind> <key>`), spawned here.
  onTabHosts: tabHosts }));
  watchSidechatClose(overlaysOf.get(core)!, sidechat);
  // ELS-CHANNEL P1b: a message to loop:<id> is one call of that loop agent's voice (in-process or <els>/loops/<id>.json command).
  channelsOf.set(core, createChannelHub({ dir: join(dirname(journalPath), 'channels'), loopVoice: loopVoiceResolver(join(dirname(journalPath), 'loops')) }));
  watchMemoClose(overlaysOf.get(core)!, memo);
  clearRestoredSidechat(overlaysOf.get(core)!);              // ELS-SIDECHAT-EDGE A4: a restored layer shows no dead session
  if (options.ps) psOf.set(core, options.ps);
  if (options.sideShell) sideShellSeams.set(core, options.sideShell);
  if (options.shellDeps) shellDepsOf.set(core, options.shellDeps);
  // JUD #39053 ⓒ1: every socket request is judged here in the server. The role comes from the
  // server-minted pane-token ledger; the CLI's env never decides anything.
  const elsDir = dirname(journalPath);
  const loadRules = rulesLoader(elsDir);
  const workspaceOf = (request: ElsRequest): string | undefined => {
    if (request.op === 'new' || request.op === 'close-workspace') return request.ws;
    if (request.op === 'overlay') {
      const ws = overlaysOf.get(core)?.workspaceOfRequest(request);
      if (!ws) return undefined;
      const listed = JSON.parse(core.list().message) as { workspaces?: Array<{ id: string; name: string }> };
      return listed.workspaces?.find((w) => w.id === ws || w.name === ws)?.name ?? ws;
    }
    if (request.op === 'child') return request.action === 'start' || request.action === 'tree' || request.action === 'summary'
      ? request.ws : request.id ? childTabsOf.get(core)?.workspaceOf(request.id) : undefined;
    if (request.op === 'record' && typeof request.pane === 'string') return core.workspaceOf(request.pane)?.name ?? recordingFor(core, request.pane)?.workspace;
    const ws = (request as { at?: { ws?: string } }).at?.ws;
    if (ws) return ws;
    const pane = (request as { pane?: string }).pane;
    if (!pane) return undefined;
    // core.list() emits {workspaces, tabs, panes} — panes is a flat array of {pane, workspace, …} rows.
    const { panes } = JSON.parse(core.list().message) as { panes: Array<{ pane: string; workspace: string }> };
    return panes.find((row) => row.pane === pane)?.workspace;
  };;
  // OP-HANDLES-L2: a coordinator grant (HQ everywhere · space coordinator in its spaces) for a pane role, audited per use.
  const grantFor = (role: ServerRole, request: ElsRequest): boolean => {
    if (role.kind !== 'hand' && role.kind !== 'peer') return false;
    const granted = coordinatorGrantForSeat(core, stateRoot, role.seat, role.pane, request);
    if (granted && granted.audit.observe !== true) {   // COORD-RIGHTS: observing is not audited per poll (read-only)
      try { appendAuditLine(join(elsDir, 'control-audit.jsonl'), `${JSON.stringify({ ...granted.audit, principal: role.kind === 'peer' ? `local:${role.uid}(${role.seat})` : `els-pane:${role.pane}(${role.seat})` })}\n`, { mode: 0o600 }); }
      catch { /* the door must not break on audit IO */ }
    }
    return !!granted;
  };
  guardRef.current = {
    classify: (claim) => paneRegistry.classify(claim),
    paneBinding: (token) => paneRegistry.spawnBinding(token),
    authorize: (role, request) => {
      if (request.op === 'new' && request.showPopup === true && request.ws === POPUP_WS && 'pane' in role && !isServerOwnerRole(role)) {
        const workspace = core.workspaceOf(role.pane);
        if (workspace) request = { ...request, ws: workspace.name };
      }
      const acting = (role.kind === 'hand' || role.kind === 'peer') && isActingSeat(elsDir, role.seat);
      const granted = grantFor(role, request);
      if (!acting && !granted && (request.op === 'new' || request.op === 'reorder')) {
        const scoped = coordinatorTabScope(role, request, loadJournal(journalPath));
        if (scoped) return scoped;
      }
      if (request.op === 'move-tab' && !isServerOwnerRole(role)) {
        const journal = loadJournal(journalPath);
        const tab = journal.tabs.find(row => row.id === request.tab);
        const popup = journal.workspaces.find(row => row.name === POPUP_WS);
        if (popup && tab?.workspaceId === popup.id)
          return { allow: false, reason: 'Only the owner can move a popup terminal to a tab.' };
      }
      if (request.op === 'rename' && request.kind === 'workspace') {
        const listed = JSON.parse(core.list().message) as { workspaces: Array<{ id: string; name: string }> };
        // Match core's name-or-id lookup exactly; execute the authorized stable id.
        const target = listed.workspaces.find(row => row.id === request.id) ?? listed.workspaces.find(row => row.name === request.id);
        const verdict = authorizeRequest(role, request, target?.name, loadRules(), undefined, acting);
        return verdict.allow && target
          ? { allow: true, verifiedRequest: { ...request, id: target.id } }
          : verdict;
      }
      if (request.op === 'rename' && request.kind === 'tab') {
        const listed = JSON.parse(core.list().message) as { workspaces: Array<{ id: string; name: string; coordinatorSeat?: string }>; tabs: Array<{ id: string; workspaceId: string; label: string }> };
        const matches = listed.tabs.filter(row => row.id === request.id);
        const named = listed.tabs.filter(row => row.label === request.id);
        const target = matches[0] ?? (named.length === 1 ? named[0] : undefined);
        const ws = listed.workspaces.find(row => row.id === target?.workspaceId);
        const seat = role.kind === 'op' ? 'OP' : role.kind === 'hand' || role.kind === 'peer' ? role.seat : undefined;
        if (!target || !ws) return { allow: false, reason: 'els: tab rename denied — target not found or name is ambiguous' };
        // ELS-TOOL-SHELL-PROOF: OP, the workspace coordinator, or the tab's owning seat (verified pane role)
        // renames a tab — the same ownership the close-tab scope check accepts.
        if (!isOpFaceSeat(seat) && (!seat || (ws.coordinatorSeat !== seat && !tabOwnedBySeat(loadJournal(journalPath), target.id, seat))))
          return { allow: false, reason: 'els: tab rename denied — only OP or the workspace coordinator may rename tabs' };
        return { allow: true, verifiedRequest: { ...request, id: target.id } };
      }
      if (request.op === 'close-tab') {
        const scope = resolveTabCloseScope(JSON.parse(core.list().message), paneRegistry.entries(), request.tab);
        const verdict = authorizeRequest(role, request, scope?.workspace, loadRules(), scope, acting, granted);
        // CLAUDE-OP-PROXY-IDENTITY ⊕ ELS-CLAUDE-OP-PANE-PROOF — the proxy/master server-set confirmation decided this close
        // (an allowed, unowned, non-OP tab, no person's yes): one proxy audit row ⊕ OP notice. Accepts disk grant (in stateRoot
        // or default proxyStateRoot) OR verified Claude OP master peer (recognised session / control-allow CLAUDE-OP principal).
        if (verdict.allow && scope && (request as { proxyConfirmed?: boolean }).proxyConfirmed === true && request.confirmed !== true
          && !scope.opTab && !scope.ownerSeats.some((seat) => seat)) {
          try {
            const diskGrant = readProxyGrant(stateRoot).grant
              ?? (stateRoot !== proxyStateRoot() ? readProxyGrant(proxyStateRoot()).grant : null);
            const masterGrantId = role.kind === 'peer' && role.seat === 'OP' && role.pane.startsWith(CLAUDE_OP_MASTER_PANE_PREFIX)
              ? role.pane.slice(CLAUDE_OP_MASTER_PANE_PREFIX.length)
              : undefined;
            const grantId = diskGrant?.grantId ?? masterGrantId;
            if (!grantId) return { allow: false, reason: 'els: close-tab denied — the proxy grant changed during authorization' };
            recordProxyAction({ op: 'els-close-unowned', target: scope.tabId, grantId, stateRoot });
          } catch { return { allow: false, reason: 'els: close-tab denied — proxy audit row could not be written' }; }
        }
        return verdict.allow && scope
          ? { allow: true, verifiedRequest: { op: 'close-tab', tab: scope.tabId, confirmed: true } }
          : verdict;
      }
      // ELS-ELEMENT-HOST: a tab host pane acts (update · close · frame) on the ONE layer it draws, whatever its workspace.
      if (request.op === 'overlay' && role.kind === 'hand' && hostPaneMayAct(loadJournal(journalPath).panes, role.pane, overlaysOf.get(core)?.stack(), request)) return { allow: true };
      return authorizeRequest(role, request, workspaceOf(request), loadRules(), undefined, acting, granted);
    },
    audit: (request, role, reason, pid, claimedPid) => {
      try { appendAuditLine(join(elsDir, 'control-audit.jsonl'), `${denialAuditLine(request, role, reason, pid, claimedPid)}\n`, { mode: 0o600 }); }
      catch { /* the door must not break on audit IO */ }
    },
    seatSet: (request) => paneRegistry.registerSeat(request.seat)
      ? { exitCode: 0, message: 'els seat: OP registered' }
      : { exitCode: 1, message: 'els seat set: only OP is supported' },
  };
  // JUD must ⓒ2-② (OP #104711): the socket starts listening only after the guard exists — no request
  // can arrive unjudged, and serveConnection denies a mutating request if the guard is somehow absent.
  // (loadJournal never writes, so a live-server refusal here leaves the journal untouched.)
  let failed = await listen(server, socketPath);
  if (failed?.code === 'EADDRINUSE') {
    const taken = await elsSocketTaken(socketPath);
    if (taken === 'live') { markReady(undefined); return { exitCode: 1, message: `els serve: a server already answers on ${socketPath}` }; }
    // A dead server's socket: connect was refused → unlink → bind once more.
    if (taken === 'dead') { try { unlinkSync(socketPath); } catch { /* removed meanwhile */ } }
    failed = await listen(server, socketPath);
  }
  if (failed) { markReady(undefined); return { exitCode: 1, message: `els serve: cannot listen on ${socketPath}: ${failed.message}` }; }
  chmodSync(socketPath, 0o600);
  let toolFailed = await listen(toolServer, toolSocketPath);
  if (toolFailed && toolFailed.code === 'EADDRINUSE') {
    const taken = await elsSocketTaken(toolSocketPath);
    if (taken === 'dead') { try { unlinkSync(toolSocketPath); } catch { /* removed meanwhile */ } }
    if (taken !== 'live') toolFailed = await listen(toolServer, toolSocketPath);
  }
  if (toolFailed) {
    markReady(undefined);
    await new Promise<void>((resolve) => server.close(() => resolve()));
    try { unlinkSync(socketPath); } catch { /* already gone */ }
    return { exitCode: 1, message: `els serve: cannot listen on ${toolSocketPath}: ${toolFailed.message}` };
  }
  chmodSync(toolSocketPath, 0o600);
  const batonDir = dirname(socketPath);
  const batonLease = new BatonLease(event => appendAuditLine(join(batonDir, 'baton-audit.jsonl'), `${JSON.stringify(event)}\n`, { mode: 0o600 }), options.now ?? Date.now);
  batonLeases.set(batonDir, batonLease);
  publishBatonSnapshot(batonDir, batonLease);
  const batonProbe = options.batonOpProbe !== undefined ? options.batonOpProbe : options.stateRoot === undefined ? {
    rows: () => (require('../pty-shell/pty-manifest.js') as typeof import('../pty-shell/pty-manifest.js')).listPtyManifestRows(),
    desired: () => (require('../nexus/host-registry/desired-sha.js') as typeof import('../nexus/host-registry/desired-sha.js')).desiredSha(),
  } : null;
  const batonWatch = new BatonWatch(batonLease, {
    rows: () => batonProbe?.rows() ?? [],
    desired: () => batonProbe?.desired(),
    incidents: () => (require('./update-all-incident.js') as typeof import('./update-all-incident.js')).liveUpdateAllIncidentDoor(stateRoot),
    ownerOf: key => (require('./update-all-incident.js') as typeof import('./update-all-incident.js')).updateAllIncidentOwner(key),
    returnLease: source => batonAutoReturn(batonDir, stateRoot, source),
    log: batonLog,
  }, options.now ?? Date.now);
  const batonTimer = setInterval(() => { batonTick(batonDir, stateRoot, batonLease, batonWatch); try { publishBatonSnapshot(batonDir, batonLease); } catch { /* expiry already revoked */ } }, 1000);
  batonTimer.unref();
  // ELS-SERVE-ORPHAN-EXIT (OP 11-22): ownership is the bound socket, yet removing the socket file
  // fires no event in Node — a serve that lost els.sock or ctl.sock used to stay alive forever with
  // every pane holder still attached (23 orphans). The guard: while both files sit exactly as bound
  // nothing happens; the first disappearance or replacement ends this owner — `lost` resolves only
  // after the self-close has finished, so the CLI's exit races nothing.
  let markLost: (reason: string) => void = () => {};
  const lost = new Promise<string>((resolve) => { markLost = resolve; });
  // JUD-B #127595 (startup race): a loss that fires while startup still awaits its HTTP listeners must stop
  // the boot — `lostReason` is what the tail of this function checks before markReady.
  let lostReason: string | undefined;
  const triggerLost = (reason: string): void => {
    if (attachState.stopping) return; // a deliberate close is not a loss
    lostReason ??= reason;
    clearInterval(socketGuardTimer);
    void close().then(() => markLost(reason), () => markLost(reason));
  };
  const boundSockets = new Map<string, { ino: number; dev: number }>(
    [socketPath, toolSocketPath].map((p) => {
      const st = statSync(p);
      return [p, { ino: st.ino, dev: st.dev }] as const;
    }));
  const socketGuardTimer = setInterval(() => {
    for (const p of [socketPath, toolSocketPath]) {
      const bound = boundSockets.get(p)!;
      let held = false;
      try {
        const st = statSync(p);
        held = !st.isSymbolicLink() && st.ino === bound.ino && st.dev === bound.dev;
      } catch { held = false; }
      if (!held) {
        triggerLost(`els serve: the bound socket ${basename(p)} disappeared — this owner ended itself`);
        return;
      }
    }
  }, options.socketGuardIntervalMs ?? 1_000);
  socketGuardTimer.unref();
  // A runtime listener error used to become an unhandled 'error' crash; it is a loss of the same kind.
  server.on('error', (error) => triggerLost(`els serve: els.sock listener failed: ${error instanceof Error ? error.message : String(error)}`));
  toolServer.on('error', (error) => triggerLost(`els serve: ctl.sock listener failed: ${error instanceof Error ? error.message : String(error)}`));
  // JUD #39057 ⓒ1③ — the person's explicit `els seat set OP` needs the owner credential outside this process env. Written only
  // once this run owns the socket (right after the bind, before any client can re-read it): a start refused above («already answers») must not overwrite the live server's token file.
  writeFileSync(join(dirname(journalPath), 'owner-token'), owner.token, { mode: 0o600 });

  // #38610 REVIEW must ① — outbound webhooks are part of the real boot: the same child events that
  // build the side tabs reach every subscribed URL (deliver is fire-and-forget inside).
  webhookOutOf.set(core, createOutboundWebhooks({ stateDir: dirname(socketPath) }));
  let httpServer: Server | undefined;
  // The busy-pane stall watcher: started once the core owns the journal, stopped in close().
  let stallAlert: StallAlert | undefined;
  // ELS-CODEX-SEAT-MAIL-WAKE: the unread-mail knock watcher, same lifetime as the stall watcher.
  let mailWakeWatcher: MailWakeWatcher | undefined;
  let shellWorkerSession: ShellWorkerSessionBridge | undefined;
  let httpV1Server: Server | undefined;
  // Queued `do` lines go out once a pane's turn is no longer running.
  const stopCpuWatch = watchIdleCpu('side', stateRoot, () => attachState.sockets.size > 0);
  const drainTimer = setInterval(() => { void core.drain(); }, 1_000);
  // ELS-PANE-AGENT-DETECT: once a second, one `ps` snapshot → what each live pane runs in its foreground now.
  const foregroundTimer = setInterval(() => { void probeForegrounds(core, options.ps); }, 1_000);
  // WORKER-UNIFY-STALL-DOOR-ONE: this process sweeps the workers whose live handles it holds, through the one stop door.
  const stallSweep = options.workerLedger
    ? startStallSweep({ store: options.workerLedger, holders: [registryHolder(workerRegistry)], who: 'els:stall-door', ...(options.now ? { now: options.now } : {}) })
    : null;
  // …and the plain `worker:` stop door of this process (person · run doctor · CLI) reaches the same live handles.
  const heldWorkers = options.workerLedger ? holdWorkersInProcess(registryHolder(workerRegistry), options.workerLedger) : null;
  const beatElsPlane = () => {
    (require('../kit/watchdog-plane/index.js') as typeof import('../kit/watchdog-plane/index.js'))
      .recordCoreLoopBeatSafe('els', { stateRoot, ...(options.now ? { at: new Date(options.now()) } : {}) });
  };
  const reapTimer = setInterval(() => { core.reapExited(); sweepSideShells(core); reconcileWorkerLedger(false); beatElsPlane(); }, options.reapIntervalMs ?? 60_000);
  const sideSweep = core.onChange(() => scheduleSideSweep(core));   // ELN-INPUT-API §4: a closed tab's side shell goes with it
  foregroundTimer.unref();
  drainTimer.unref();
  reapTimer.unref();
  const orphanIdle = lifecyclePolicy ? createOrphanIdleCheck(lifecyclePolicy.orphanIdleMs) : undefined;
  attachState.clientActivity = orphanIdle?.activity;
  const orphanWatch = orphanIdle ? core.onChange(orphanIdle.activity) : undefined;
  attachState.lifecycle = (request, requester) => {
    if (attachState.stopping) return { exitCode: 1, message: 'els: the server is stopping' };
    if (request.action === 'refresh') {
      const build = JSON.parse(serverBuildStamp() || '{}') as { sha?: string };
      if (!build.sha || request.sha !== build.sha) return { exitCode: 1, message: 'els: the new server is not ready' };
      refreshShaByServer.set(core, build.sha);
      return { exitCode: 0, message: 'Screen update announced' };
    }
    if (request.action !== 'reap' || request.pid !== process.pid || !orphanIdle || !lifecyclePolicy)
      return { exitCode: 1, message: 'els: no matching server to check' };
    const scope = orphanScope(stateRoot, prodInstanceRoot(), options.launchWorktree, options.testUniverse);
    const eligible = orphanIdle.eligible(scope, () => core.hasLivePanes() ||
      [...liveSockets].some(socket => socket !== requester && !socket.destroyed) ||
      hasLiveServeChild(stateRoot, process.pid, lifecyclePolicy.timeoutMs));
    if (!scope || !eligible) return { exitCode: 1, message: 'els: server remains active or protected' };
    // Close the admission path in the same turn as the final check. The response is sent before SIGTERM.
    attachState.stopping = true;
    const retire = (): void => {
      requester.off('finish', retire);
      requester.off('close', retire);
      options.retireOrphan?.();
    };
    requester.once('finish', retire);
    requester.once('close', retire);
    return { exitCode: 0, message: scope };
  };

  const close = async (): Promise<void> => {
    cliClosing = true;
    for (const client of openingCodexClients) void client.close();
    for (const pane of cliPanes) workerRegistry.stop(pane, 'ELS server shutdown');
    cliCompletion.dispose();
    orphanWatch?.dispose();
    stopCpuWatch();
    clearInterval(batonTimer);
    if (batonLeases.get(batonDir) === batonLease) { batonLeases.delete(batonDir); opReporters.delete(batonDir); autoExcluded.delete(batonDir); }
    ceoWiring?.stop();
    mailHub.stop(); // ELS-SERVER-EVENT-HUB-NO-DB-POLL — the watcher dies with its server; the badge state keeps its memory.
    mailBadgeState.dispose(); // JUD-B #132880 — frees the resync timer and the off-thread compute worker.
    capsules.dispose();
    channelsOf.get(core)?.dispose(); // ELS-CHANNEL: pending waits answer «timeout» instead of hanging on a dead server.
    // D1a must-1(JUD-B #107693): attach 연결을 stopAll() «앞에» 서버 떠남으로 끝낸다 — 이 뒤 pane 들은 홀더에서 살아
    // 있고 새 서버가 입양한다. 이 경로에서 «pane exited» 를 보내면 클라가 자식이 죽은 줄로 뷰를 끊는다.
    attachState.stopping = true;
    const attachSockets = new Set(attachState.sockets);
    for (const attach of attachState.sockets) {
      try { attach.end(SERVER_STOPPING_END); } catch { /* already gone */ }
      // A peer that neither reads nor closes its end must not hold the shutdown: the end line is already queued for it, so after
      // a short grace the connection is dropped (the pane is untouched — the holder keeps it).
      const drop = setTimeout(() => attach.destroy(), ATTACH_STOP_GRACE_MS);
      drop.unref?.();
    }
    attachState.sockets.clear();
    clearInterval(drainTimer);
    clearInterval(foregroundTimer);
    clearInterval(reapTimer);
    stallSweep?.stop();
    heldWorkers?.release();
    sideSweep.dispose();
    clearInterval(socketGuardTimer);
    stallAlert?.stop();
    mailWakeWatcher?.stop();
    shellWorkerSession?.dispose();
    core.stopAll();
    // ELS-SERVE-EXIT-NOW (JUD-B #127564 ② · OP #127681): an idle client holds `close()` forever (idle 연결이
    // 소켓 삭제 뒤 3.5s 생존) — every remaining open connection is cut now; attach sockets keep the queued
    // stop line + grace above, so the end is immediate without breaking the pane handoff.
    for (const socket of liveSockets) {
      if (attachSockets.has(socket)) continue;
      try { socket.destroy(); } catch { /* already gone */ }
    }
    liveSockets.clear();
    if (httpV1Server) await new Promise<void>((resolve) => httpV1Server!.close(() => resolve()));
    disposeRecordings(core); // every `els record` tap dies with its server; `--stop` disposed its own earlier.
    if (httpServer) await new Promise<void>((resolve) => httpServer!.close(() => resolve()));
    // OP #129648 (JUD security HOLD on #39569): bun's `listener.close()` unlinks the bound PATH
    // unconditionally — it never checks the inode (probed: evidence-bun-close-unlink-1122). The old
    // pin-and-relink shield still had a check-then-act window: a file swapped onto the path after
    // the pin stage's stat was deleted by the listener close, then the stale pin was relinked —
    // a takeover during the exit could be severed by the exit itself. Prescription: a listener is
    // closed ONLY while the path still holds this process's own bound inode — that close removes
    // our own file and nothing else. A socket this serve no longer owns (lost or replaced) is
    // never closed here at all: the fd dies with the process exit, and the exit never unlinks,
    // links or otherwise touches a path it does not own.
    const closeListenerIfOwned = (listener: Server, p: string): Promise<void> => {
      const bound = boundSockets.get(p)!;
      try {
        const st = statSync(p);
        if (st.isSymbolicLink() || st.ino !== bound.ino || st.dev !== bound.dev) return Promise.resolve(); // not ours — untouched
      } catch { return Promise.resolve(); } // absent — nothing to remove; the fd dies with the process
      return new Promise<void>((resolve) => listener.close(() => resolve()));
    };
    await Promise.all([closeListenerIfOwned(server, socketPath), closeListenerIfOwned(toolServer, toolSocketPath)]);
  };
  const refused = core.start();
  if (refused) {
    markReady(undefined);
    await close();
    return refused;
  }
  core.reapExited();
  // ELS-LS-HQ-CACHE-1: reconcile probes remote hosts (offline answers cached on this reporter) — never blocks startup;
  // from here on the reap tick runs the same reconcile on the same reporter.
  ledgerReconcileArmed = true;
  reconcileWorkerLedger(true);
  // ELS-ELEMENT-HOST-FU ②: an element's tab comes back as that element — a host pane that lost its PTY is drawn again.
  try { tabHosts.restore(overlaysOf.get(core)?.stack().layers ?? []); } catch { /* the layers stay; frame switch still works */ }
  // ELS-ORPHAN-SERVE-REAP (OP #131393③ · 골 #132048③): a stateRoot can keep holder residue nobody owns —
  // a SIGKILL'd holder never runs its cleanup, and a SIGKILL'd serve leaves live detached holders no server
  // will ever adopt (reattach only ever looks at journal panes). Now that the journal load has judged the
  // claimed panes, the boot sweeps the rest: dead residue is unlinked, and a live orphan holder's PTY child
  // is ended so its own exit path finishes the cleanup. A journal that cannot be read fails closed — no reap.
  try {
    const claimedPanes = new Set(loadJournal(journalPath).panes.map((pane) => pane.id));
    sweepOrphanHolderResidue(stateRoot, (paneId) => claimedPanes.has(paneId));
  } catch { /* fail-closed: an unreadable journal owns everything — nothing is reaped */ }
  // ELS owns the channel and the same durable mail ledger as its OP tab. A restart scans
  // pending rows before polling Telegram, even when the remote offset already advanced.
  const ceoMailPath = join(stateRoot, 'msg', 'messages.db');
  try {
    ceoWiring = startCeoChannelWiring({
      env: process.env,
      stateDir: join(stateRoot, 'ceo-channel'),
      sideStateRoot: stateRoot,
      mailPath: ceoMailPath,
      ...(options.ceoClock ? { clock: options.ceoClock } : {}),
      ws: process.env.ELANOUS_WS?.trim() || 'elanous-daemon',
      ...(options.ceoFetchImpl ? { fetchImpl: options.ceoFetchImpl } : {}),
      post: (envelope) => {
        const store = openMsgStore(ceoMailPath);
        try { return store.post(envelope); } finally { store.close(); }
      },
    });
    if (ceoWiring) void ceoWiring.run();
  } catch { /* CEO adapter failure never blocks the ELS control door. */ }
  // 2.5. Busy panes that produce no new output for STALL_MS alert the owner (mail + receipt);
  // `stall: false` or ELANOUS_ELS_STALL_MS=0 disables the watcher outright.
  if (options.stall !== false) stallAlert = startStallAlert(core, { stateRoot, ...(options.stall ?? {}) });
  // 2.6. ELS-CODEX-SEAT-MAIL-WAKE: a non-eln seat pane (codex CLI 등) that cannot watch its own inbox
  // gets one «우편 확인» knock when the mail ledger records a change — event subscription(fs.watch),
  // 주기 폴링·env 스위치 없음(OP #132156) · idle pane only · one per episode · receipt.
  // `mailWake: false`(시험 솔기) disables the watcher outright.
  if (options.mailWake !== false) mailWakeWatcher = startMailWakeWatcher(core, { receiptsPath: join(dirname(socketPath), 'mail-wake.jsonl'), ...(options.mailWake ?? {}) });
  // SHELL-WORKER-SESSION: reuse the shared workerLedger whenever provided unless caller explicitly disables it.
  if (options.shellWorkerSession !== false) {
    const resolvedStore = (options.shellWorkerSession && options.shellWorkerSession.store) ?? options.workerLedger;
    if (resolvedStore) {
      const swOpts = options.shellWorkerSession;
      shellWorkerSession = createShellWorkerSessionBridge({
        shellRegistry: swOpts?.shellRegistry ?? getShellRegistry(),
        elsCore: core,
        store: resolvedStore,
        ws: swOpts?.ws ?? 'HQ',
        cwd: swOpts?.cwd ?? stateRoot,
        owner: swOpts?.owner ?? null,
        ...(options.now ? { now: options.now } : {}),
        bindOnRegister: swOpts?.bindOnRegister ?? 'explicit',
      });
    }
  }
  // 3. The read window for federated hosts, when asked for: it answers from this owner's journal in memory.
  if (options.http) {
    try { httpServer = await startElsHttp(core, options.hostName ?? elsHostName(), options.http, doPolicy(stateRoot), {
      show: made => showPopup(core, made),
      operate: (request, source) => operatePopupTerminal(core, request, {
        host: options.hostName ?? elsHostName(), stateDir: elsDir, owner: false,
        principal: { id: `remote:${source.replace(/^::ffff:/, '')}`, kind: 'cli' },
        rules: () => pinAllowList(elsDir, journalControl(loadJournal(journalPath)).resolve),
        hide: pane => hidePopup(core, pane),
        focus: pane => focusPreparedPopup(core, pane, request.action === 'focus'),
      }),
    }); trackSockets(httpServer); }
    catch (error) {
      markReady(undefined);
      await close();
      return { exitCode: 1, message: `els serve: cannot open --http ${options.http.host}:${options.http.port}: ${error instanceof Error ? error.message : String(error)}` };
    }
  }
  // 3b. The /els/v1 API through the control door (#38453 REVIEW must ①): a real consumer on the real boot path —
  //     the execute is this core, so an allowed request drives the same panes `els do/send/read/ls` drive.
  if (options.httpV1) {
    // #38453 REVIEW must ② — the pane kind is the server's to say, never the request's: until the core exposes
    // its command ledger every pane counts as a shell, so a dangerous do waits for a person (fail closed; this
    // server does not wire an approver yet, so it is held, not sent).
    const paneIsShell = (): boolean => true;
    const execute: ControlExecute = async (input) => {
      // #38608 REVIEW must ① — a caller's workspace is a claim; the journal is the truth. Read and typing
      // (do, send) are refused when the named pane lives in another workspace, whatever the rule said
      // about the claimed pair.
      if (input.action === 'read' || input.action === 'do') {
        const owner = core.workspaceOf(input.target.pane);
        if (owner !== undefined && owner.id !== input.target.workspace && owner.name !== input.target.workspace) {
          return { exitCode: 2, message: `els http v1: pane ${input.target.pane} is not in workspace ${input.target.workspace} (it is in ${owner.name})` };
        }
      }
      if (input.action === 'read') return core.read(input.target.pane);
      if (input.action === 'status') return core.list();
      if (input.action === 'new') return { exitCode: 2, message: 'els http v1: new is not wired to this server yet' };
      const text = input.text ?? '';
      // #38453 REVIEW must ④ — the executor sees the path the caller used: /send is raw input, /do is a shell line.
      return input.path === '/els/v1/send' ? core.send(input.target.pane, text) : core.do(input.target.pane, text, `http ${input.principal.id}`);
    };
    try {
      httpV1Server = await startElsHttpV1({
        stateDir: dirname(socketPath),
        patRoot: options.httpV1.patRoot,
        execute,
        paneIsShell,
        // #38609 REVIEW must ⓑ — one nonce ledger for the life of this server.
        nonces: new Map(),
        ...(options.httpV1.rateLimitPerMinute !== undefined ? { rateLimitPerMinute: options.httpV1.rateLimitPerMinute } : {}),
      }, options.httpV1.bind);
      trackSockets(httpV1Server);
    } catch (error) {
      markReady(undefined);
      await close();
      return { exitCode: 1, message: `els serve: cannot open the v1 API on ${options.httpV1.bind.host}:${options.httpV1.bind.port}: ${error instanceof Error ? error.message : String(error)}` };
    }
  }
  // JUD-B #127595 (static risk, unreproduced): a loss that fired while startup awaited its HTTP listeners
  // used to fall through to markReady — this owner has already ended; it must not come back ready.
  if (lostReason !== undefined) {
    markReady(undefined);
    if (httpV1Server) await new Promise<void>((resolve) => httpV1Server!.close(() => resolve()));
    if (httpServer) await new Promise<void>((resolve) => httpServer!.close(() => resolve()));
    return { exitCode: 1, message: lostReason };
  }
  beatElsPlane();
  markReady(core);
  return { server, core, close, lost, workerRegistry, openCliWorker, capsules, ...(shellWorkerSession ? { shellWorkerSession } : {}), ...(httpV1Server ? { httpV1: httpV1Server } : {}) };
}
