// `elanous side` = the `els` bin. `serve` runs the one owner (journal + pane PTYs); ls/new/read/send are requests to
// it and never write the journal. Stage 2: `ls` and `read` also reach the remote hosts in els/hosts.json through their
// read window (`serve --http`), read-only. attach·wait·close·send to remote hosts come later.

import { currentTriggerRoot } from '../loops/trigger-install-paths.js';
import { sideCommand, type ClientLayout } from '../els/client-layout.js';
import { blockedSeatsLine, blockedSeatsSummary, boardSpaceOf, filterPanesBySeatState, parsePaneSeatStatus, parseStateFilter, statusBoardLines, viewerSpaces, liveHandsSpace } from '../els/seat-status.js';
import { isWaiting, seatMarks } from '../els/seat-marks.js';
import { wordOfSeatState } from '../els/status-vocab.js';
import { SEAT_STATES } from '../agent-events/protocol.js';
import { findTreeRoot, getAppliedGlobalTestRoot } from './test-flag.js';
import { treeFromScriptPath } from '../instance/leader.js';
import { loadElsLifecyclePolicy } from '../els/lifecycle-policy.js';
import { endWithTestOwner } from '../els/test-holder-cleanup.js';
import { execInPlace } from '../tui/exec-in-place.js';
import { buildCommitTime, cliBuildIdentity, versionLabel } from '../version/build-stamp.js';
import { readWorkspaceFile, type WorkspaceConfig } from '../els/workspace-config.js';
import { workspaceUp } from '../els/workspace-up.js';
import { createHash } from 'node:crypto';
import { elsSkillText, type SkillVerb } from '../els/skill.js';
import { formatPaneStatus, UNRECOGNISED_PROMPT, type PaneStatus } from '../els/pane-status.js';
import { execFile, spawn, spawnSync } from 'node:child_process';
import { statSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir, hostname } from 'node:os';
import { getElanousConfigDir } from '../elanous-config-dir.js';
import { effectiveInstanceRoot, prodInstanceRoot, sameInstanceRoot } from '../instance/resolve.js';
import { createLoopFactsSource } from '../els/loop-agents.js';
import { nexusRootDir } from '../nexus/paths.js';
import { WorkerRegistryStore } from '../nexus/worker-registry/store.js';
import { readSubagentUxFromStore, type SubagentUxProjection } from '../nexus/worker-registry/subagent-ux.js';
import { liveStateRoot } from '../loop-agent/live.js';
import { spawnElanous } from '../instance/spawn-elanous.js';
import { dirname, join, resolve as resolvePath } from 'node:path';
import { Help, type Command } from 'commander';
import { elanousStateRoot } from '../autopilot/state-paths.js';
import type { AttachAppDeps, RelaunchView } from '../els/attach-app.js';
import { attachEls, isRestartAnnounced, isServerAway, noteAfterFrame, RECONNECT_NOTE, type AttachHandlers } from '../els/attach-client.js';
import { createInputHold, createReconnectGate, giveUpMessage, loadReconnectPolicy } from '../els/reconnect.js';
import type { WheelRoute } from '../pty-shell/registry.js';
import { attachElsOverSsh, resolveSshAttach } from '../els/attach-ssh.js';
import { runSshReadBridge } from '../els/attach-ssh-read-bridge.js';
import { parseAddress } from '../els/address.js';
import type { FederatedHost } from '../els/hosts.js';
import { createLineDecoder } from '../els/wire.js';
import { guardLeave, realProcess } from '../els/attach-leave.js';
import { sidebarWidthFor } from '../els/attach-view.js';
import { watchOverlays } from '../els/overlay-watch-client.js';
import { configPopupStyleSource } from '../els/popup-style.js';
import { parseStack } from '../els/overlay-stack.js';
import { lineText, openSlowLine, publishLine, readLines } from '../els/slow-line.js';
import { buildBadge, changedRowsPaint, createAppFrameWriter, createPaneViewMouse, createKeyDecoder, createPrefixFilter, drawView, ENTER_PANE_VIEW, ENTER_VIEW, fitCells, LEAVE_PANE_VIEW, LEAVE_VIEW, lastScreenText, statusLine } from '../els/attach-view.js';
import { attachRemote } from '../els/remote-attach-client.js';
import { copyText } from '../els/pane-selection.js';
import { parseTileGrid, TILE_GRIDS } from '../els/tile-view.js';
import { requestEls } from '../els/client.js';
import { createPictureReceiver, type PictureReceiver } from '../els/picture-road/receiver.js';
import { saveAttachmentBlob } from '../boot/attachment-store.js';
import { stateDirSourceForChild } from '../agent/identity-env.js';
import { AUTO_ACTING_FALLBACKS, AUTO_ACTING_SEAT } from '../els/baton.js';
import { readPipedStdin } from './piped-stdin.js';
import { registerPopupTerminalCommands } from './els-popup-terminal-cli.js';
import { grepScreens, type GrepHit, type GrepScreen } from '../els/pane-grep.js';
import type { ElsResult } from '../els/core.js';
import { tabBadge } from '../els/tab-badge.js';
import { proxyAwareSender } from '../proxy/proxy-identity.js';
import { countTabBuilds, updateAllRetiredSeats, updateAllElsTabs, updateAllReasonText, updateResultsTable, updatePreview, updateSummary, updateInstallProgress, type UpdateAllDeps, type UpdatePane } from '../els/update-all.js';
import { clearSeatUpdateHold, readSeatUpdateHold, seatUpdateHoldLine, writeSeatUpdateHold } from '../els/seat-update-hold.js';
import { remoteUpdateActor, runRemoteUpdate, type RemoteUpdateTransport } from '../els/remote-update.js';
import { runSeatControl, runSeatProvider, runSeatProviderBatch } from './seat-control-cli.js';
import { detectSeatTui } from '../seat/seat-boot-preamble.js';
import { resolveSeatStateRoot, syncSeatRegistryFromEls } from '../loops/msg-wake.js';
import type { LiveSeatPane } from '../loops/seat-registry.js';
import { openSeat } from '../els/seat-open.js';
import { waitForCodexHandFirstTurnReadback } from '../seat/codex-hand-launch.js';
import { runSeatMigrateCli } from '../els/seat-migrate.js';
import { listPtyManifestRowsStrict, stampPtyManifestSeat } from '../pty-shell/pty-manifest.js';
import { requestRemotePtyControl } from '../pty-shell/pty-control-ipc.js';
import { desiredSha } from '../nexus/host-registry/desired-sha.js';
import { liveLandRepo } from '../land-graph/land-repo.js';
const loadSelfUpdate = () => require('./self-update.js') as typeof import('./self-update.js');
import type { PaneState } from '../els/space.js';
import { askHitlOnTerminal, controlledDo, controlledInput, journalControl, registerChannelCommands, registerFanoutCommands } from '../els/control-cli.js';
import { prepareOpUpdate, readStandingApproval, revokeStandingApproval, standingApprovalPath, writeStandingApproval } from '../els/update-all-op-approval.js';
import { debug } from '../debug/log.js';
import { mcpCardHitlAsk } from '../els/mcp-hitl.js';
import { misplacedOptionHint, withNewDefaults } from '../els/cli-args.js';
import { createFederation } from '../els/federation.js';
import { elsJournalPath, findPane, loadJournal } from '../els/journal.js';
import { emptyJournal } from '../els/space.js';
import { withHerdrHost } from '../els/herdr-host.js';
import { importHerdr } from '../els/herdr-import.js';
import { defaultHerdrCliRunner } from '../pty-shell/herdr-prompt.js';
import { registerPeekWatchCommands, type PeekDeps, type PeekPaneRow } from './els-peek-cli.js';
import { herdrCreated, herdrPanes, herdrTabs, herdrWorkspaces } from '../els/herdr-shape.js';
import { keysToBytes } from '../els/keys.js';
import { elsHostsPath, fetchHostJson, loadHostRegistry, registeredHostAtExecution, type HostRegistry } from '../els/hosts.js';
import { parseHttpBind } from '../els/http.js';
import { humanOwnerToken } from '../els/human-terminal-auth.js';
import { AUTH_OWNER_TOKEN_ENV, AUTH_PANE_TOKEN_ENV } from '../els/server-auth.js';
import { insideElsPane, NESTED_ELS_MESSAGE } from '../els/nesting.js';
import { createControlledBackend, createSocketBackend, serveElsMcpStdio } from '../els/mcp-serve.js';
import {
  defaultProjectHandCount,
  isProjectHandRuntime,
  listOnboardedProjects,
  onboardProjectSpace,
  PROJECT_HAND_RUNTIMES,
  type ProjectHandRuntime,
} from '../els/project-space-onboard.js';
import { writeFullySync } from './stdout-flush.js';
import { emitCliHookState, type CliHookSource } from '../els/cli-hook-state.js';
import { elsHostName, elsSocketPath, elsSocketTaken, elsToolSocketPath, type ElsRequest } from '../els/protocol.js';
// CLI-LAZY-IMPORT — the server (`side serve` · ~2,000 modules), the ACP bridge, the attach app and the element renderers belong
// to the screen and serve paths only. `els ls` · `side new` · `side send` are socket requests — they load none of these.
const elsServer = () => require('../els/server.js') as typeof import('../els/server.js');
const elsAcpServe = () => require('../acp/els-acp-serve.js') as typeof import('../acp/els-acp-serve.js');
const attachApp = () => require('../els/attach-app.js') as typeof import('../els/attach-app.js');
const elements = () => require('../els/elements/index.js') as typeof import('../els/elements/index.js');
import { loadRemoteLsPolicy } from '../els/remote-ls-policy.js';
import { federation, federationListing, loopRowsForListing } from '../els/federation-client.js';
import { ensureServer, elanousCommandFor, serveCommandFor, supervisorOff, supervisorOn, supervisorPaths, supervisorStatus, type SupervisorDeps } from '../els/supervisor.js';

function emit(result: ElsResult): void {
  writeFullySync(result.exitCode === 0 ? 1 : 2, `${result.message}\n`);
  process.exit(result.exitCode);
}

function cliRequest(request: ElsRequest): ElsRequest {
  if (request.op !== 'close' && request.op !== 'close-tab' && request.op !== 'close-workspace') return request;
  const outgoing = { ...request, origin: 'cli' };
  return outgoing;
}
const ask = async (request: ElsRequest): Promise<void> => emit(await requestEls(elsSocketPath(), cliRequest(request)));

// ELS-REMOTE-LS-TOLERANCE: a host's /els/ls wait, the remote cadence and the down judgement are policy
// (graphs/policies/els-remote-ls.yaml — msb1 under load answered in up to 2.35 s, past the old 2 s bound).

// 출처: ELS-EXTERNAL-SURFACES §3.1 — a person at the terminal has this long to approve a dangerous shell line.
const HITL_TIMEOUT_MS = 60_000;

/** `<state>/els` — the allow list and the audit log live next to the journal. */
function elsControlDir(): string {
  return dirname(elsJournalPath());
}

/** The journal says which workspace a pane belongs to, and whether it is a shell (pty). A missing journal is an unknown pane. */
async function lookupLocalPane(ref: string): Promise<{ readonly workspace: string; readonly pane: string; readonly shell: boolean } | undefined> {
  let journal;
  try { journal = loadJournal(elsJournalPath()); }
  catch { return undefined; }
  const pane = findPane(journal, ref);
  const tab = pane ? journal.tabs.find((row) => row.id === pane.tabId) : undefined;
  const ws = tab ? journal.workspaces.find((row) => row.id === tab.workspaceId) : undefined;
  if (!pane || !ws) return undefined;
  return { workspace: ws.name || ws.id, pane: pane.id, shell: pane.kind === 'pty' };
}

/** The journal gives pane lookup and allow-list name → id resolution. An unreadable journal resolves nothing. */
function localControl(): ReturnType<typeof journalControl> {
  try { return journalControl(loadJournal(elsJournalPath())); }
  catch { return journalControl(emptyJournal()); }
}

/** `els send`: a host-qualified pane on another registered host has no local PTY (the local owner answered «unknown
 *  pane») — route it through the federation's remote line door, the path `els do` takes. `--no-enter` has no remote door. */

/** UPDATE-ALL-GRAPH: the live ports of the update-all engine, shared by the SSH child (--local-only) and the graph's nodes
 *  (src/els/update-all-graph-node.ts). `preApproved` = the terminal approval the CLI door already asked (graph input). */
export function buildUpdateAllDeps(o: {
  readonly sender: () => string | null;
  readonly approvedTarget?: string;
  readonly localOnly?: boolean;
  readonly onlyTabs?: readonly string[];
  readonly preApproved?: boolean;
  readonly progress: (message: string) => void;
  readonly onInstallStatus?: (status: 'already up to date (skipped)' | 'updated') => void;
  readonly askTerminal?: () => Promise<boolean>;
}): UpdateAllDeps {
  const registryPath = elsHostsPath(elanousStateRoot());
  let listedRegistry: HostRegistry | undefined;
  let processTreeCache: ReadonlyMap<number, number> | undefined | null = null;
  let declaredSeatRuntimes: Readonly<Record<string, string>> | null = null;
  const sender = o.sender;
  return {
    sender,
    progress: o.progress,
    expectedDesired: o.approvedTarget,
    prepare: async () => {
      // Reuse guarded catch-up and keep the OP HITL in this command's install→migrate path.
      // RES-INFRA operates only after an independently verified install.
      // ELS-UPDATE-ALL-BY-OP: a CEO standing-approval record replaces the terminal prompt once the target is installed here.
      if (sender() !== 'OP') return;
      const { runCatchUp } = await import('./self-update-catch-up.js');
      const target = o.approvedTarget;
      const status = await prepareOpUpdate({
        target,
        installedCommit: () => loadSelfUpdate().readInstalledIdentity().installedCommit,
        containsTarget: (targetSha, installedSha) => {
          const root = liveLandRepo().root;
          return root !== null && spawnSync('git', ['-C', root, 'merge-base', '--is-ancestor', targetSha, installedSha], { timeout: 5_000, stdio: 'ignore' }).status === 0;
        },
        desired: () => desiredSha(),
        standing: () => readStandingApproval(standingApprovalPath(elanousStateRoot())),
        interactive: o.preApproved === true || (o.askTerminal !== undefined && process.stdin.isTTY === true),
        askTerminal: async () => o.preApproved === true || (o.askTerminal ? await o.askTerminal() : false),
        runCatchUp: (approveOp, out) => runCatchUp({ seat: 'OP', restart: false, expectedDesired: target }, { approveOp, out }),
        log: (event, data) => debug.log('els', event, data),
        stderr: line => process.stderr.write(`${line}\n`),
      });
      o.onInstallStatus?.(status);
    },
    target: () => ({ desired: desiredSha(), installed: loadSelfUpdate().readInstalledIdentity().installedCommit }),
    list: async () => {
      const fed = federation(); // Derives and syncs targets before binding the execution snapshot.
      listedRegistry = loadHostRegistry(registryPath);
      const listed = await fed.list();
      if (listed.exitCode !== 0) throw new Error(listed.message);
      const all = JSON.parse(listed.message) as { panes: UpdatePane[]; hosts: { name: string; reach: string }[]; hostsProblem?: string; rejectedHosts?: string[] };
      // WATCHED-TAB-WAITS: when was a person last active in each open tab of this host. A server without the answer changes nothing.
      const people = await requestEls(elsSocketPath(), { op: 'ls', people: true });
      try {
        const at = people.exitCode === 0 ? (JSON.parse(people.message) as { peopleAt?: Record<string, number> }).peopleAt ?? {} : {};
        all.panes = all.panes.map(pane => pane.reach === 'local' && pane.pane && at[pane.pane] !== undefined ? { ...pane, personAt: at[pane.pane] } : pane);
      } catch { /* no answer = as before */ }
      return o.localOnly ? { ...all, panes: all.panes.filter(pane => pane.reach === 'local'), hosts: all.hosts.filter(host => host.reach === 'local') } : all;
    },
    seats: listPtyManifestRowsStrict,
    retiredSeats: () => updateAllRetiredSeats(elanousStateRoot()),
    seatRuntime: (seat) => {
      if (declaredSeatRuntimes === null) {
        const map: Record<string, string> = {};
        try {
          const decl = readWorkspaceFile(process.cwd(), homedir()).config;
          if (decl?.seats) {
            for (const [id, cfg] of Object.entries(decl.seats)) {
              if (cfg?.runtime) map[id] = cfg.runtime;
            }
          }
        } catch { /* federation declaration unavailable */ }
        declaredSeatRuntimes = map;
      }
      return declaredSeatRuntimes[seat];
    },
    // OP P1 #134152: one ps snapshot per run feeds the ancestor-chain pane↔TUI matching.
    processTree: () => {
      if (processTreeCache === null) {
        try {
          const table = spawnSync('ps', ['-eo', 'pid=,ppid='], { encoding: 'utf8', timeout: 5_000, maxBuffer: 4 * 1024 * 1024 });
          const tree = new Map<number, number>();
          if (table.status === 0) for (const line of String(table.stdout).split('\n')) {
            const match = line.trim().match(/^(\d+)\s+(\d+)$/);
            if (!match) continue;
            const pid = Number(match[1]), ppid = Number(match[2]);
            if (Number.isSafeInteger(pid) && Number.isSafeInteger(ppid)) tree.set(pid, ppid);
          }
          processTreeCache = tree;
        } catch { processTreeCache = undefined; }
      }
      return processTreeCache;
    },
    migrate: (seat, expected) => runSeatControl(seat, 'migrate', {
      sender,
      rows: listPtyManifestRowsStrict,
      send: (id, action, payload, options) => requestRemotePtyControl(id, action, payload, options),
    }, expected),
    restartLoopView: async ({ pane, agent }) => {
      const wsFromAddr = pane.address.includes(':') ? pane.address.split(':')[1]?.split('/')[0] : undefined;
      const ws = pane.workspace || wsFromAddr || 'GRD'; // GRD-SPACE-ORG-RENAME: the guardian space (was SUP)
      const closeReq = pane.tab
        ? ({ op: 'close-tab', tab: pane.tab, confirmed: true } as const)
        : ({ op: 'close', pane: pane.pane ?? pane.address.split('/').pop() ?? pane.address, confirmed: true } as const);
      const closed = await requestEls(elsSocketPath(), cliRequest(closeReq));
      if (closed.exitCode !== 0) return { ok: false, detail: closed.message };
      const root = resolvePath(import.meta.dir, '../..');
      const opened = await requestEls(elsSocketPath(), {
        op: 'new',
        ws,
        cwd: pane.cwd || root,
        title: pane.title || agent,
        // LOOP-TABS-KEEP-LIVE-TABS: `current`, never this process's own build — an update pass that outlived an install opened every view on the old one
        command: [process.execPath, join(currentTriggerRoot(root), 'bin', 'elanous.mjs'), 'loop', 'view', agent, '--state-root', effectiveInstanceRoot()],
      });
      return opened.exitCode === 0 ? { ok: true, detail: ws } : { ok: false, detail: opened.message };
    },
    stampSeat: stampPtyManifestSeat,
    sleep: (ms) => new Promise(resolve => setTimeout(resolve, ms)),
    now: () => Date.now(),
    localOnly: o.localOnly,
    onlyTabs: o.onlyTabs,
    deferBusy: o.localOnly,
    // ELS-BATON-AUTO-ON-RESTART: acting seat first, hand OP → TC, then OP; the server returns it when the new OP registers.
    baton: {
      acting: AUTO_ACTING_SEAT,
      fallbacks: AUTO_ACTING_FALLBACKS,
      hand: async (reason, exclude, acting) => {
        const reply = await requestEls(elsSocketPath(), { op: 'baton', action: 'auto-hand', reason, exclude, acting });
        return reply.exitCode === 0 ? { ok: true } : { ok: false, reason: reply.message };
      },
      giveBack: async (memo) => (await requestEls(elsSocketPath(), { op: 'baton', action: 'auto-return', handoff: memo })).exitCode === 0
        && (await requestEls(elsSocketPath(), { op: 'baton', action: 'status' })).message.trim() === 'null',
      skip: async (reason) => { await requestEls(elsSocketPath(), { op: 'baton', action: 'auto-skip', reason }); },
    },
    remoteUpdate: o.localOnly ? undefined : async (host, panes, desired) => {
      if (!listedRegistry) throw new Error('els host listing snapshot absent');
      const registered = registeredHostAtExecution(registryPath, listedRegistry, host.name);
      const { installingHost } = await import('../worker/fleet-canary-ledger.js');
      return installingHost(elanousStateRoot(), crypto.randomUUID(), host.name, async () => invokeCliRemoteUpdate(registered, panes, desired, {
        env: process.env,
        sender,
        writeStderr: line => process.stderr.write(line),
      }));
    },
  };
}

/** The OP terminal HITL with the update preview (seat counts per host) — true = approved. */
function updatePreviewAsk(approvedTarget: string | undefined): () => Promise<boolean> {
  return async () => {
    const answer = await federation().list();
    if (answer.exitCode !== 0) throw new Error('Seat list unavailable');
    const listing = JSON.parse(answer.message) as Parameters<typeof updatePreview>[0];
    const identity = loadSelfUpdate().readInstalledIdentity();
    return (await askHitlOnTerminal(HITL_TIMEOUT_MS)(updatePreview(listing, identity.installedVersion, identity.installedCommit, approvedTarget ?? ''))) === 'approve';
  };
}

/** The SSH child of a remote update (`side update-all --local-only --json`): this host only, the in-process engine,
 *  one machine-readable result line for the parent's remote node. Unchanged behavior, through the rail ledger door. */
async function runLocalOnlyUpdateAll(o: { sender: () => string | null; approvedTarget?: string; json: boolean; onlyTabs?: readonly string[] }): Promise<void> {
  let installStatus: 'already up to date (skipped)' | 'updated' | undefined;
  const { liveRailDoor } = await import('../kit/stage-ledger/rail-live.js');
  const run = async (): Promise<void> => {
    try {
      const result = await updateAllElsTabs(buildUpdateAllDeps({
        sender: o.sender, approvedTarget: o.approvedTarget, localOnly: true, onlyTabs: o.onlyTabs, onInstallStatus: s => { installStatus = s; },
        askTerminal: updatePreviewAsk(o.approvedTarget),
        progress: message => {
          if (o.json) {
            const match = /^Remaining seats: ([0-9]{1,6}) · ([0-9]{1,6})s remaining$/.exec(message);
            if (match) process.stderr.write(`ELS_UPDATE_PROGRESS remaining=${match[1]} eta=${match[2]}\n`);
          } else process.stderr.write(`els update-all: ${message}\n`);
        },
      }));
      const { liveUpdateAllIncidentDoor, recordUnidentifiedTabIncidents } = await import('../els/update-all-incident.js');
      // UNIDENTIFIED-TABS-OWNER: seatless stale eln tabs open `unidentified-tab-stale` incidents (owner = liaison-map update-all owner).
      for (const line of recordUnidentifiedTabIncidents(result.rows, liveUpdateAllIncidentDoor(elanousStateRoot())).lines) process.stderr.write(`els update-all: ${line}\n`);
      if (!o.json && installStatus) process.stderr.write(`${updateInstallProgress(installStatus, result.requested)}\n`);
      if (o.json) process.stdout.write(`ELS_UPDATE_ALL_RESULT=${JSON.stringify({ ...result, desired: result.pinnedSha ?? desiredSha(), installed: result.pinnedSha ?? loadSelfUpdate().readInstalledIdentity().installedCommit })}\n`);
      else process.stdout.write(`${result.reason ? `els update-all: ${updateAllReasonText(result.reason, o.sender(), process.cwd())}\n` : ''}${updateSummary(result.rows)}\n${updateResultsTable(result.rows)}\n`);
      if (!result.ok) process.exitCode = 1;
    } catch (error) {
      process.exitCode = 1;
      process.stderr.write(`els update-all: ${error instanceof Error ? error.message : String(error)}\n`);
    }
  };
  const door = await liveRailDoor({ kind: 'update-all', door: 'els update-all --local-only', actor: o.sender() ?? null, target: o.approvedTarget ?? null },
    async () => { await run(); const rc = typeof process.exitCode === 'number' ? process.exitCode : 0; return { value: rc, rc, target: loadSelfUpdate().readInstalledIdentity().installedCommit || null }; });
  if (door.refused) { process.exitCode = 1; process.stderr.write(`els update-all: rail ledger refused: ${door.reason}${door.incidentKey ? ` · incident ${door.incidentKey}` : ''}\n`); }
}

export async function routeElsSend(pane: string, text: string, enter: boolean, deps: {
  localHost: string; from: string;
  remoteDo: (pane: string, text: string, from: string) => Promise<ElsResult>;
  local: (request: ElsRequest) => Promise<ElsResult>;
}): Promise<ElsResult> {
  const address = parseAddress(pane);
  if (address && address.host !== '' && address.host !== deps.localHost) {
    if (!enter) return { exitCode: 2, message: `els send --no-enter: ${pane} is on host ${address.host} — remote panes take whole lines only (els send without --no-enter, or els do)` };
    return deps.remoteDo(pane, text, deps.from);
  }
  return deps.local(enter ? { op: 'send-verified', pane, text } : { op: 'send', pane, text });
}

/** HAND-LLM-ERROR-AUTO-RESUME (대표 12-02): `els input host:ws/tab/pane` was denied «invalid input request or unknown target» —
 *  the owner control door resolves only this host's journal. A pane on another host takes the same line through the els do
 *  path (that host's server queues it and marks «⇢ from»), like `els send`. A local (or this-host) pane keeps the door. */
export async function routeElsInput(pane: string, text: string, from: string, deps: {
  localHost: string;
  remoteDo: (pane: string, text: string, from: string) => Promise<ElsResult>;
  local: (request: ElsRequest) => Promise<ElsResult>;
}): Promise<ElsResult> {
  const address = parseAddress(pane);
  if (address && address.host !== '' && address.host !== deps.localHost) return deps.remoteDo(pane, text, from);
  return deps.local({ op: 'input-line', pane, text, from });
}


/** ELS-GREP-PANES (칸5): one pattern across the last screen of every pane. The local panes are ONE `grep` request to
 *  the owner (it renders live PTYs plainly and never writes the journal); every remote pane — the registered hosts
 *  and the herdr rows — is one read on its host's read window, the same path `els read` takes (the thin herdr branch:
 *  a read per pane, nothing more). A pane that cannot be read is reported in `errors`, never silently skipped. */
async function grepEverywhere(pattern: string): Promise<ElsResult> {
  if (pattern === '') return { exitCode: 2, message: 'els grep: needs a pattern' };
  const fed = federation();
  const listed = await fed.list();
  if (listed.exitCode !== 0) return listed;
  const rows = (JSON.parse(listed.message) as { readonly panes: { readonly address: string; readonly reach?: string }[] }).panes;
  const hits: GrepHit[] = [];
  const errors: string[] = [];
  const local = await requestEls(elsSocketPath(), { op: 'grep', pattern });
  if (local.exitCode !== 0) errors.push(local.message);
  else {
    const swept = JSON.parse(local.message) as { readonly hits: readonly GrepHit[]; readonly errors: readonly string[] };
    hits.push(...swept.hits);
    errors.push(...swept.errors);
  }
  const screens: GrepScreen[] = [];
  for (const row of rows) {
    if (row.reach === 'local') continue; // already covered by the one local grep request
    const read = await fed.read(row.address);
    if (read.exitCode !== 0) { errors.push(`els grep: cannot read ${row.address}: ${read.message}`); continue; }
    screens.push({ address: row.address, screen: read.message });
  }
  hits.push(...grepScreens(pattern, screens));
  return { exitCode: 0, message: JSON.stringify({ hits, errors }, null, 2) };
}

/** The real supervisor environment: launchctl, a detached `side serve`, the real clock. */
function supervisorDeps(): SupervisorDeps {
  const stateRoot = elanousStateRoot();
  return {
    stateRoot,
    isDefaultState: sameInstanceRoot(stateRoot, prodInstanceRoot()),
    platform: process.platform,
    paths: supervisorPaths(stateRoot),
    serveCommand: serveCommandFor({ prefixEnv: process.env.ELANOUS_INSTALL_PREFIX, home: homedir(), exists: existsSync, execPath: process.execPath, entry: process.argv[1] }),
    pathEnv: process.env.PATH ?? '/usr/bin:/bin:/usr/local/bin',
    uid: process.getuid?.() ?? 501,
    launchctl: async (args) => {
      const run = spawnSync('launchctl', [...args], { encoding: 'utf8' });
      return { code: run.status ?? 127, output: `${run.stdout ?? ''}${run.stderr ?? ''}${run.error ? String(run.error) : ''}` };
    },
    systemctl: async (args) => {
      const run = spawnSync('systemctl', ['--user', ...args], { encoding: 'utf8', timeout: 60_000 });
      return { code: run.status ?? 127, output: `${run.stdout ?? ''}${run.stderr ?? ''}${run.error ? String(run.error) : ''}` };
    },
    spawnDetached: (command, logPath) => {
      mkdirSync(dirname(logPath), { recursive: true, mode: 0o700 });
      const log = openSync(logPath, 'a', 0o600);
      spawn(command[0]!, command.slice(1), { detached: true, stdio: ['ignore', log, log] }).unref();
    },
    serverState: () => elsSocketTaken(elsSocketPath(stateRoot)),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    now: () => Date.now(),
    notify: (line) => { process.stderr.write(`${line}\n`); },
  };
}

/** ELS-SKILL: every visible els command as typed (`els pane send-keys <pane> <keys...>`) with its own description —
 *  read from the real command table, so the guide cannot miss a verb. */
/** FEDERATION HAND POOL — every federation pane (seat ⊕ status) as the status board sees it; [] when els does not answer. */
/** The federated pane list for the hand pool — null when it could not be read (the pool then falls back to the ledgers alone). */
/** ELS-PEEK-WATCH — the two read-only doors `els peek` / `els watch` (and `eln seat peek|watch`) use: the federated
 *  pane list and one pane's screen. Nothing else of the els server is touched. */
export function peekDeps(): PeekDeps {
  const fed = federation();
  return {
    listPanes: async () => {
      const answer = await fed.list();
      if (answer.exitCode !== 0) throw new Error(answer.message);
      return (JSON.parse(answer.message) as { panes?: PeekPaneRow[] }).panes ?? [];
    },
    readScreen: async (address) => { const read = await fed.read(address); return { ok: read.exitCode === 0, text: read.message }; },
  };
}

// The federation reads (ls · pool panes · pane rows · screen · do · loop rows) live in src/els/federation-client.ts
// (CHAIN-CUT-9) so live loops and kits read the federation without importing this CLI entry; re-exported unchanged.
export {
  federationDo, federationListing, federationPaneRows, federationPanesForPool, federationReadScreen, loopRowsForListing,
  parseFederationPoolPanes,
} from '../els/federation-client.js';

export function skillVerbs(side: Command): SkillVerb[] {
  const visible = (command: Command): boolean => !(command as unknown as { _hidden?: boolean })._hidden && !command.name().startsWith('_');
  const usageOf = (command: Command, prefix: string): string => {
    const args = command.registeredArguments.map((arg) => (arg.required ? `<${arg.name()}${arg.variadic ? '...' : ''}>` : `[${arg.name()}${arg.variadic ? '...' : ''}]`)).join(' ');
    return `${prefix} ${command.name()}${args ? ` ${args}` : ''}`;
  };
  const verbs: SkillVerb[] = [];
  for (const command of side.commands.filter(visible)) {
    const children = command.commands.filter(visible);
    if (children.length === 0) { verbs.push({ usage: usageOf(command, 'els'), summary: command.description() }); continue; }
    for (const child of children) verbs.push({ usage: usageOf(child, `els ${command.name()}`), summary: child.description() });
  }
  return verbs;
}

/** `els ls` lines from the federated list JSON — one per pane: address, state, badge, title, build, cwd. The badge is the one the pane's own els server computed
 *  (its clock, so a remote host's stall is judged there); a list without it falls back to the stall rule on `lastEventAtMs` and `nowMs`. */
export function paneListLines(listJson: string, nowMs: number): string[] {
  const listed = JSON.parse(listJson) as { panes: { address: string; title: string; state: string; cwd: string; viewerCount?: number; personKeyAt?: number; badgeLabel?: string; lastEventAtMs?: number; build?: { sha?: string | null; age?: string }; git?: GitLabelRow; status?: unknown; unreadMail?: { count?: unknown } | null }[] };
  // SIDETAB-TWO-MARKS: «⚪✋» (activity + attention) leads the title; a seat waiting on a person is listed first.
  const markOf = (row: (typeof listed.panes)[number]): { text: string; person: boolean } => {
    const status = parsePaneSeatStatus(row.status);
    const mail = row.unreadMail?.count;
    const marks = seatMarks({ word: status ? wordOfSeatState(status.state) === 'exited' ? 'idle' : wordOfSeatState(status.state) : row.state,
      ...(status ? { seatState: status.state, ...(status.reason ? { seatReason: status.reason } : {}), seatSource: status.source, ...(status.detail ? { seatDetail: status.detail } : {}) } : {}), ...(typeof mail === 'number' ? { unread: mail } : {}) });
    // HAND-RAISE-SEMANTICS: a seat waiting on another party is idle in slot 1 too (⚪⏳ — the same as the sidebar's rowState).
    const parked = marks.needsPerson || (status !== undefined && isWaiting(status.state, status.reason, status.source, status.detail));
    return { text: `${parked ? '⚪' : marks.activity}${marks.attention}`, person: marks.needsPerson };
  };
  const ordered = [...listed.panes].sort((a, b) => Number(markOf(b).person) - Number(markOf(a).person));
  return listed.panes.length === 0
    ? ['els: no panes yet — open one with `els new` (defaults: $SHELL, this folder)']
    : ordered.map((row) => `${row.address}  ${row.state.padEnd(7)} ${row.badgeLabel ?? tabBadge({ state: row.state as PaneState, ...(row.lastEventAtMs === undefined ? {} : { lastEventAtMs: row.lastEventAtMs }) }, nowMs).label} ${gitBadge(row.git) ? `${gitBadge(row.git)} ` : ''}${markOf(row).text} ${row.title} ${buildBadge(row.build, '[자체보고·미인증:unknown unknown]')}  ${row.cwd}  viewers=${row.viewerCount ?? 'unknown'} person-input=${row.personKeyAt === undefined ? 'unknown' : new Date(row.personKeyAt).toISOString()}`);
}

/** ELS-GIT-AWARENESS-HERDR (OP #139752) — the git label of a pane row as one display token: `[branch]`,
 *  `↑N` ahead, `↓N` behind, `*` dirty; absent when git could not answer (herdr's sidebar label, els' list line). */
export interface GitLabelRow { branch: string; ahead: number; behind: number; dirty: boolean; root?: string | null }

export function gitBadge(git: GitLabelRow | undefined): string {
  if (!git || typeof git.branch !== 'string' || git.branch.length === 0) return '';
  const counts = `${git.ahead > 0 ? `↑${git.ahead}` : ''}${git.behind > 0 ? `↓${git.behind}` : ''}`;
  return `[${git.branch}${counts}${git.dirty ? '*' : ''}]`;
}

/** 판정식 ② — panes grouped by their git worktree root; panes outside any repo keep their order in a trailing group. */
export interface WorktreeGroup { readonly root: string | null; readonly panes: { address: string; title: string; state: string; cwd: string }[] }

export function worktreeGroups(listJson: string): WorktreeGroup[] {
  const listed = JSON.parse(listJson) as { panes: { address: string; title: string; state: string; cwd: string; git?: GitLabelRow }[] };
  const groups = new Map<string | null, WorktreeGroup['panes']>();
  for (const pane of listed.panes) {
    const root = pane.git && typeof pane.git.root === 'string' ? pane.git.root : null;
    const bucket = groups.get(root) ?? [];
    bucket.push({ address: pane.address, title: pane.title, state: pane.state, cwd: pane.cwd });
    groups.set(root, bucket);
  }
  const ordered = [...groups.entries()].sort((a, b) => (a[0] === null ? 1 : b[0] === null ? -1 : a[0].localeCompare(b[0])));
  return ordered.map(([root, panes]) => ({ root, panes }));
}

/** `els worktree list` — one header per worktree, the panes under it; non-repo panes last without a header. */
export function worktreeListLines(listJson: string): string[] {
  const groups = worktreeGroups(listJson);
  const lines: string[] = [];
  for (const group of groups) {
    if (group.root !== null) lines.push(group.root);
    for (const pane of group.panes) lines.push(`${group.root !== null ? '  ' : ''}${pane.address}  ${pane.state.padEnd(7)} ${pane.title}`);
  }
  return lines.length === 0 ? ['els: no panes yet'] : lines;
}

/** 판정식 ③ — `els worktree remove` may not take a worktree that still has a live pane inside (cwd equal or below it). */
export function worktreeRemoveGuard(cwds: readonly string[], worktree: string): { ok: boolean; reason?: string } {
  const target = worktree.replace(/\/+$/, '') || worktree;
  for (const cwd of cwds) {
    if (cwd === target || cwd.startsWith(`${target}/`)) return { ok: false, reason: `pane cwd still inside: ${cwd}` };
  }
  return { ok: true };
}

type CoordinatorRequest = { readonly op: 'coordinator'; readonly ws: string; readonly seat?: string };

/** Register coordinator assignment; the client does not write the journal. */

/** HAND-TAB-ONE-CONTRACT 3/3 ⓑ — after a tab opens or closes, seat-registry.json follows the live els panes (msg-wake
 *  syncSeatRegistryFromEls · seat-registry.ts reconcileElsBindings). `opened` = seats `els seat` / `els up` just opened
 *  (their pane is an agent pane → wake opt-in). Fail-open: a refused sync is one stderr line, never a failed command. */
export interface SeatRegistrySyncResult {
  readonly ok: boolean;
  readonly written: boolean;
  readonly stage?: 'server-seat-read' | 'registry-write';
  readonly reason?: string;
  readonly changes?: readonly { readonly seat: string; readonly change: string; readonly target?: string }[];
}

export interface SyncSeatRegistryDeps {
  readonly readLivePanes?: () => Promise<readonly LiveSeatPane[] | null>;
  readonly seatStateRoot?: string;
  readonly writeRegistry?: typeof syncSeatRegistryFromEls;
  readonly stderr?: (line: string) => void;
}

/** Read seat identity returned by the els server when `els new` creates an agent pane. */
export function createdSeatFromNewAnswer(message: string): string | undefined {
  try {
    const parsed = JSON.parse(message) as { seat?: unknown };
    if (typeof parsed.seat !== 'string') return undefined;
    const seat = parsed.seat.trim().toUpperCase();
    return seat.length > 0 ? seat : undefined;
  } catch { return undefined; }
}

/** Reflect live els seats into seat-registry.json. A successful command must not silently imply failed registration. */
export async function syncSeatRegistry(opened: ReadonlySet<string> = new Set(), deps: SyncSeatRegistryDeps = {}): Promise<SeatRegistrySyncResult> {
  const stderr = deps.stderr ?? ((line: string) => process.stderr.write(line));
  try {
    const live = deps.readLivePanes ? await deps.readLivePanes() : await (await import('./seat-cli.js')).liveElsPanes();
    if (!live) {
      const reason = `els server seat identity unavailable${opened.size ? ` for ${[...opened].join(', ')}` : ''}`;
      if (opened.size) stderr(`els: seat registry not synced: ${reason}\n`);
      return { ok: false, written: false, stage: 'server-seat-read', reason };
    }
    const liveSeats = new Set(live.map((pane) => pane.seat.toUpperCase()));
    const missing = [...opened].filter((seat) => !liveSeats.has(seat.toUpperCase()));
    if (missing.length) {
      const reason = `server seat identity missing for ${missing.join(', ')}`;
      stderr(`els: seat registry not synced: ${reason}\n`);
      return { ok: false, written: false, stage: 'server-seat-read', reason };
    }
    const write = deps.writeRegistry ?? syncSeatRegistryFromEls;
    const result = write(live, opened, { seatStateRoot: deps.seatStateRoot ?? resolveSeatStateRoot() });
    if (result.written) stderr(`els: seat registry ${result.changes.filter((change) => change.change !== 'ambiguous').map((change) => `${change.seat} ${change.change}`).join(' · ')}\n`);
    return { ok: true, written: result.written, changes: result.changes };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    stderr(`els: seat registry not synced: ${reason}\n`);
    return { ok: false, written: false, stage: 'registry-write', reason };
  }
}

export function registerCoordinatorCommands(workspace: Command, send: (request: CoordinatorRequest) => Promise<void>): void {
  workspace.command('coordinator <workspace> [seat]')
    .description('Assign the host coordinator workspace, or the coordinator seat in a workspace')
    .allowExcessArguments(false)
    .action((ws: string, seat?: string) => send({ op: 'coordinator', ws, ...(seat === undefined ? {} : { seat }) }));
}

/** OP P0 #133752 ① — the els server must come from the installed build: since 11-21 21:23 the mshq server ran
 *  from the retired worktree `els-api-ceo-channel` (b2d3285f), feeding owner-unreachable / disk I/O error /
 *  database is locked. A serve entry under a git worktree directory is exactly that mistake. */
export function worktreeServeEntry(entry: string | undefined): boolean {
  return typeof entry === 'string' && (entry.includes('/worktrees/') || entry.includes('/repo.git/worktrees/'));
}

export function registerElsCommands(program: Command): void {
  const side = program.command('side').description('Elanous Side (els) — workspaces, tabs and panes in one screen; the command is `els`. In a terminal, bare `els` opens the whole screen.');
  side.configureHelp({ commandUsage: (command) => command === side
    ? `els ${command.usage()}`
    : new Help().commandUsage(command).replace(/^\S* side(?= |$)/, 'els') });
  side.command('where').description('Show the screen layout of each attached els client')
    .option('--json', 'print compact JSON')
    .action(async (options: { json?: boolean }) => {
      const result = await requestEls(elsSocketPath(), { op: 'where' });
      if (result.exitCode !== 0 || options.json) { emit(result); return; }
      const layouts = JSON.parse(result.message) as ClientLayout[];
      emit({ ...result, message: layouts.length ? JSON.stringify(layouts, null, 2) : 'No els screen is attached.' });
    });
  side.command('line').description('How far behind each attached els screen is: bytes waiting, terminal answer time, key to screen time')
    .option('--json', 'print compact JSON')
    .action((options: { json?: boolean }) => {
      const rows = readLines(elanousStateRoot());
      emit({ exitCode: 0, message: options.json ? JSON.stringify(rows) : lineText(rows) });
    });
  side.command('ui').description('Check side panel UI templates')
    .command('lint <files...>').description('Lint UI screen or component files')
    .action(async (files: string[]) => {
      const { runUiLint } = attachApp();
      const result = runUiLint(files);
      (result.code === 0 ? process.stdout : process.stderr).write(`${result.out}\n`);
      process.exitCode = result.code;
    });
  const panel = side.command('side').description('Change the right panel of the attached els screen');
  const changePanel = (raw: unknown): Promise<void> | void => {
    const command = sideCommand(raw);
    if (!command) { emit({ exitCode: 2, message: 'Use view <shell|files|obsidian> or width <cols|%>.' }); return; }
    return ask({ op: 'side-panel', command });
  };
  panel.command('show').description('Show the right panel').action(() => changePanel({ action: 'show' }));
  panel.command('hide').description('Hide the right panel').action(() => changePanel({ action: 'hide' }));
  panel.command('view <view>').description('Show shell, files, or obsidian').action((view: string) => changePanel({ action: 'view', view }));
  panel.command('width <width>').description('Set the right panel width in columns or percent of the terminal').action((width: string) => changePanel({ action: 'width', width }));
  // `els` with no arguments: make sure a server answers (supervisor, installed on first use), then show the spaces.
  // Stage 1 shows the list; the live pane view arrives with the attach stages.
  side.option('--list', 'print the panes as lines instead of opening the screen (also what a pipe gets)');
  side.option('--side', 'open with the side list shown (remembered for next time)');
  side.option('--no-side', 'open with the side list hidden (remembered for next time)');
  side.option('--on <computer>', 'open the els screen of another computer over ssh; comes back by itself when the connection was lost');
  side.option('--skill', 'print the usage guide for coding agents (markdown) and exit');
  // ELS-SKILL: the last line of `els --help` points agents at the guide.
  side.addHelpText('after', '\nAgents: run `els --skill` for the usage guide (verbs, rules, what not to do).');
  side.action(async (options: { list?: boolean; side?: boolean; skill?: boolean; on?: string }) => {
    if (options.skill) { process.stdout.write(elsSkillText(skillVerbs(side))); return; }
    if (options.on !== undefined) { process.exitCode = await (await import('../els/on-computer.js')).runElsOn(options.on); return; }
    // A second full screen inside an els pane would be a frame in a frame: say so (rc 1) before anything is started.
    if (!options.list && process.stdin.isTTY && process.stdout.isTTY && insideElsPane(process.env, elsSocketPath())) { emit({ exitCode: 1, message: NESTED_ELS_MESSAGE }); return; }
    const ready = await ensureServer(supervisorDeps());
    if (!ready.ok) { emit({ exitCode: 1, message: ready.message }); return; }
    // In a terminal: the whole screen at once, spaces on the left, the live pane on the right (herdr's way in).
    if (!options.list && process.stdin.isTTY && process.stdout.isTTY) { adoptOwnerCredential(); process.exitCode = await runAppView(options.side); return; }
    const answer = await federation().list();
    if (answer.exitCode !== 0) { emit(answer); return; }
    emit({ exitCode: 0, message: paneListLines(answer.message, Date.now()).join('\n') });
  });
  // ELS-GIT-AWARENESS-HERDR (OP #139752): `els worktree …` — list groups panes by their git worktree; open opens a
  // worktree in a pane (cwd set to the worktree, never the repo's own ws — herdr #4293); remove refuses while a live
  // pane still sits inside it.
  const worktreeGroup = side.command('worktree [sub] [path]').description('Git worktrees: list panes per worktree, open one in a pane, or remove an empty one');
  worktreeGroup.allowExcessArguments(false).action(async (sub?: string, path?: string) => {
    if (sub === undefined || sub === 'list') {
      const answer = await federation().list();
      if (answer.exitCode !== 0) { emit(answer); return; }
      emit({ exitCode: 0, message: worktreeListLines(answer.message).join('\n') });
      return;
    }
    if (typeof path !== 'string' || path.length === 0) { emit({ exitCode: 2, message: 'els worktree: open/remove needs a worktree path' }); return; }
    if (sub === 'open') {
      const resolved = spawnSync('git', ['-C', path, 'rev-parse', '--show-toplevel'], { encoding: 'utf8' });
      const root = resolved.status === 0 ? resolved.stdout.trim() : '';
      if (root === '') { emit({ exitCode: 2, message: `els worktree open: not a git worktree: ${path}` }); return; }
      adoptOwnerCredential();
      const made = withNewDefaults({ cwd: root, command: [], title: `worktree ${root.split('/').pop() ?? root}` }, process.env, root);
      emit(await requestEls(elsSocketPath(), { op: 'new', ws: made.ws, cwd: made.cwd, command: made.command, ...(made.title ? { title: made.title } : {}) }));
      return;
    }
    if (sub === 'remove') {
      const list = await federation().list();
      if (list.exitCode !== 0) { emit(list); return; }
      const panes = (JSON.parse(list.message) as { panes: { cwd: string }[] }).panes;
      const guard = worktreeRemoveGuard(panes.map((pane) => pane.cwd), path);
      if (!guard.ok) { emit({ exitCode: 2, message: `els worktree remove: ${guard.reason}` }); return; }
      const removed = spawnSync('git', ['worktree', 'remove', path], { encoding: 'utf8' });
      emit(removed.status === 0 ? { exitCode: 0, message: `els worktree remove: removed ${path}` } : { exitCode: 1, message: `els worktree remove: ${removed.stderr.trim() || removed.stdout.trim() || 'git could not remove it'}` });
      return;
    }
    emit({ exitCode: 2, message: 'els worktree: subcommand must be list, open or remove' });
  });
  // `els seat set OP`: a `seat` command with a `set` subcommand (a single `seat set <seat>` string would register `seat`
  // taking the two arguments <set> <seat>, so the documented form failed with "only OP is supported").
  const seatGroup = side.command('seat [seat]')
    .description('Open a seat tab, or register OP with `els seat set OP`')
    .option('--verify-first-turn', 'wait for first-turn `eln work next` readback (rc=0, Permission denied=0) on a codex seat');
  seatGroup.allowExcessArguments(false).action(async (seat?: string, opts?: { verifyFirstTurn?: boolean }) => {
    if (!seat) { seatGroup.help(); return; }
    adoptOwnerCredential();
    const resume = takeRelaunchView();
    if (resume && process.stdin.isTTY && process.stdout.isTTY && !insideElsPane(process.env, elsSocketPath())) {
      process.exitCode = await runAppView(undefined, undefined, undefined, resume);
      return;
    }
    const stateRoot = resolveSeatStateRoot();
    const sendEls = (request: Parameters<typeof requestEls>[1]) => requestEls(elsSocketPath(), request);
    const openedAtMs = Date.now();
    const answer = await openSeat(seat, stateRoot, sendEls, {
      ...(opts?.verifyFirstTurn ? {
        readback: ({ seat: seatName, pane }) => waitForCodexHandFirstTurnReadback({
          seat: seatName,
          pane,
          stateRoot,
          openedAtMs,
          request: sendEls,
        }),
      } : {}),
    });
    if (answer.exitCode !== 0) { process.stderr.write(`${answer.message}\n`); process.exitCode = answer.exitCode; return; }
    await syncSeatRegistry(new Set([seat.toUpperCase()]));
    const result = JSON.parse(answer.message) as { pane: string; address?: string; existing: boolean };
    if (process.stdin.isTTY && process.stdout.isTTY && !insideElsPane(process.env, elsSocketPath())) {
      process.exitCode = await runAppView(undefined, result.pane);
    } else if (insideElsPane(process.env, elsSocketPath())) {
      const focus = await requestEls(elsSocketPath(), { op: 'seat-focus', pane: result.pane });
      if (focus.exitCode !== 0) process.stderr.write(`${focus.message}\n`);
      process.exitCode = focus.exitCode;
    } else {
      process.stderr.write(`els seat: ${result.existing ? 'already open' : 'opened'} ${seat.toUpperCase()} ${result.address ?? result.pane}; focus requires an ELS terminal\n`);
      process.exitCode = 1;
    }
  });
  const seatCmd = seatGroup.command('set <seat>').description('register the OP seat — the server owner\'s explicit act from the person\'s terminal (JUD #39057 ⓒ1③)');
  seatCmd.action(async (seat: string) => {
    // The owner credential lives next to the socket (written at serve start); this terminal is not a pane.
    const ownerTokenFile = join(dirname(elsSocketPath()), 'owner-token');
    try { process.env.ELANOUS_ELS_OWNER_TOKEN = readFileSync(ownerTokenFile, 'utf-8').trim(); }
    catch { console.error('els seat set: no owner token found — no els server state in this directory'); process.exitCode = 1; return; }
    const reply = await requestEls(elsSocketPath(), { op: 'seat-set', seat });
    if (reply.message) console.log(reply.message);
    process.exitCode = reply.exitCode ?? 1;
  });
  seatGroup.command('model <seat> <provider> [model]')
    .description('Switch a live seat (or ALL-HANDS) provider/model at the next turn boundary without restart (TC #261636)')
    .action(async (seat: string, provider: string, model?: string) => {
      const target = seat.trim().toUpperCase();
      const deps = {
        sender: proxyAwareSender('seat-control', `model ${target} ${provider}`, () => detectSeatTui(process.cwd())?.seat ?? null),
        rows: listPtyManifestRowsStrict,
        send: (id: string, action: 'seat-model', payload: { targetSeat: string; expectedSessionId: string; provider: string; model?: string }, options: { timeoutMs: number; requesterSeat: string }) =>
          requestRemotePtyControl(id, action, payload, options),
      };
      const result = target === 'ALL-HANDS'
        ? await runSeatProviderBatch(provider, model, deps)
        : await runSeatProvider(target, provider, model, deps);
      if (result.status !== 'success') process.exitCode = 1;
      console.log(JSON.stringify(result));
    });
  seatGroup.command('migrate <seat>')
    .description('Migrate a seat into ELS in one fail-closed command: stop confirm → runtime/model pin → footer check → priority HANDOFF → LIVE 1-turn & mail receipt')
    .option('--runtime <runtime>', 'seat runtime: eln | codex | claude', 'eln')
    .option('--provider <provider>', 'explicit provider (required for eln; ignores global llm.model)')
    .option('--model <model>', 'explicit pinned model (required; never falls back to global llm.model)')
    .option('--ws <workspace>', 'destination ELS workspace', 'HQ')
    .option('--handoff <path>', 'explicit HANDOFF.md path (default: canonical seat-state HANDOFF.md)')
    .option('--dry-run', 'validate pinned launch spec and canonical HANDOFF without stopping or spawning processes')
    .option('--json', 'emit JSON receipt')
    .action(async (seat: string, opts: { runtime?: string; provider?: string; model?: string; ws?: string; handoff?: string; dryRun?: boolean; json?: boolean }) => {
      const result = await runSeatMigrateCli({
        seat,
        stateRoot: resolveSeatStateRoot(),
        ...(opts.runtime ? { runtime: opts.runtime } : {}),
        ...(opts.provider ? { provider: opts.provider } : {}),
        ...(opts.model ? { model: opts.model } : {}),
        ...(opts.ws ? { ws: opts.ws } : {}),
        ...(opts.handoff ? { handoff: opts.handoff } : {}),
        ...(opts.dryRun ? { dryRun: true } : {}),
        request: (r) => requestEls(elsSocketPath(), cliRequest(r)),
      });
      console.log(JSON.stringify(result.receipt));
      process.exitCode = result.exitCode;
    });

  const baton = side.command('baton').description('Delegate or return the OP acting lease');
  baton.command('hand <owner>').requiredOption('--to <seat>').requiredOption('--reason <reason>').requiredOption('--ttl <duration>')
    .description('Issue an OP acting lease (TTL e.g. 30m)')
    .action((owner: string, opts: { to: string; reason: string; ttl: string }) => {
      const match = /^(\d+)(s|m|h)$/.exec(opts.ttl);
      const ttlMs = match ? Number(match[1]) * ({ s: 1000, m: 60000, h: 3600000 } as Record<string, number>)[match[2]!]! : 0;
      return ask({ op: 'baton', action: 'hand', owner, acting: opts.to, reason: opts.reason, ttlMs });
    });
  baton.command('take <owner>').requiredOption('--handoff <text>', 'handled mail and decisions')
    .description('OP takes back the lease with a handoff')
    .action((owner: string, opts: { handoff: string }) => ask({ op: 'baton', action: 'take', owner, handoff: opts.handoff }));
  baton.command('return').requiredOption('--handoff <text>', 'handled mail and decisions')
    .description('Acting TC returns the lease with a handoff')
    .action((opts: { handoff: string }) => ask({ op: 'baton', action: 'return', owner: 'OP', handoff: opts.handoff }));
  baton.command('status').description('Read the server-owned active lease')
    .action(() => ask({ op: 'baton', action: 'status' }));

  const supervisor = side.command('supervisor').description('The launchd user agent that keeps the els server running: on · off · status');
  supervisor.command('on').description('Install/start the supervisor (and clear "off")')
    .action(async () => emit({ exitCode: 0, message: await supervisorOn(supervisorDeps()) }));
  supervisor.command('off').description('Stop the supervisor and do not start it automatically again')
    .action(async () => emit({ exitCode: 0, message: await supervisorOff(supervisorDeps()) }));
  supervisor.command('status').description('Is the agent installed, is the server answering')
    .action(async () => { const deps = supervisorDeps(); emit({ exitCode: 0, message: supervisorStatus(deps, await deps.serverState()) }); });
  side.command('refresh', { hidden: true }).description('Announce a screen update and clean up unused background servers')
    .action(async () => {
      const { refreshElsClients, sweepElsOrphans } = await import('../els/lifecycle.js');
      const signalled = await refreshElsClients(elsToolSocketPath(), cliBuildIdentity().sha);
      try { await sweepElsOrphans(effectiveInstanceRoot(), 'els-refresh'); }
      catch (error) { debug.log('els', 'orphan-serve-scan-failed', { error: String(error), entrance: 'els-refresh' }); }
      emit(signalled
        ? { exitCode: 0, message: 'Screen update announced' }
        : { exitCode: 1, message: 'The updated screen server did not answer' });
    });
  side.command('serve')
    .description('Run the els server: the one owner of the journal and the pane PTYs (run once, by a supervisor)')
    .option('--http <address:port>', 'also open the read-only window for federated els (loopback or tailnet address only)')
    .action(async (opts: { http?: string }) => {
      // LLM-SPEND-METERING: 데몬 신원 스탬프 — 신원 env 없이 시작해도 계량이 unattributed 로 남지 않게.
      { const { ensureDaemonSpendIdentity } = await import('../allocation/daemon-identity.js'); ensureDaemonSpendIdentity('els-side-serve'); }
      const http = opts.http === undefined ? undefined : parseHttpBind(opts.http);
      if (typeof http === 'string') { emit({ exitCode: 2, message: http }); return; }
      if (worktreeServeEntry(process.argv[1])) {
        const entry = process.argv[1] ?? '';
        if (sameInstanceRoot(elanousStateRoot(), prodInstanceRoot())) {
          emit({ exitCode: 1, message: `els serve: refusing to run the production els server from a worktree build (${entry}) — install first, then serve (출처: #133752 ①)` });
          process.exitCode = 1;
          return;
        }
        process.stderr.write(`els serve: worktree 빌드에서 기동(설치본 아님) — ${entry} (출처: #133752 ①)\n`);
      }
      // ELS-WORKER-LEDGER-LIVE: the served els writes its panes into the ONE worker registry — the nexus file of this config dir.
      const workerLedger = await (await import('../els/worker-ledger-live.js')).openElsWorkerLedger();
      const launchWorktree = [findTreeRoot(process.cwd()), process.argv[1] ? treeFromScriptPath(process.argv[1]) : null]
        .find(root => {
          if (!root) return false;
          try { return statSync(join(root, '.git')).isFile(); } catch { return false; }
        }) ?? undefined;
      const started = await elsServer().startElsServer({
        ...(http ? { http } : {}), ...(workerLedger ? { workerLedger } : {}),
        launchWorktree, testUniverse: getAppliedGlobalTestRoot() === elanousStateRoot(),
        retireOrphan: () => { process.kill(process.pid, 'SIGTERM'); },
      });
      if ('exitCode' in started) { emit(started); return; }
      process.stdout.write(`els serve: listening on ${elsSocketPath()} (pid ${process.pid})\n`);
      // SIDETAB-LOOP-AGENTS-FU: loop-agent tabs come back with the server — one detached `loop trigger tabs` (idempotent) a few
      // seconds after listening; a failure only means no loop tabs until the next register/promote.
      setTimeout(() => { try { spawnElanous(['loop', 'trigger', 'tabs'], { stdio: 'ignore', detached: true }).unref(); } catch { /* best effort */ } }, 3_000).unref();
      const stop = (): void => { void started.close().then(() => process.exit(0)); };
      process.once('SIGTERM', stop);
      process.once('SIGINT', stop);
      endWithTestOwner(elanousStateRoot(), stop);
      // ELS-SERVE-ORPHAN-EXIT (OP 11-22): a serve whose bound socket vanished ends itself — no orphan holders.
      void started.lost.then((reason) => { process.stderr.write(`${reason}\n`); process.exit(1); });
    });
  side.command('mcp').description('els as an MCP server').command('serve')
    .description('Serve els over stdio MCP (line-delimited JSON-RPC): tools els_ls·els_read·els_do·els_new·els_status, resources els://pane/<address>/screen|events')
    .option('--read-only', 'Read-only MCP surface (Aside): expose only els_ls/els_read/els_status and deny write actions at the control door')
    .option('--allow-ws <ws...>', 'Restrict MCP access to listed workspace ids/names')
    .option('--allow-pane <pane...>', 'Restrict MCP access to listed pane ids')
    // The one control door (§3.1): principal mcp-stdio:<clientInfo.name> · default deny via control-allow.json · -32001.
    // Dangerous shell `do` asks a person out-of-band: one approval card (desktop · PWA Agents · Telegram) raced with the
    // confirm channels (stdin is the protocol); nobody answers → timeout → not sent (DESKTOP-SHELL-1 scene 8).
    .action(async (opts: { readOnly?: boolean; allowWs?: string[]; allowPane?: string[] }) => {
      const readOnly = Boolean(opts.readOnly);
      await serveElsMcpStdio(
        createControlledBackend({
          stateDir: elsControlDir(),
          lookup: lookupLocalPane,
          inner: createSocketBackend(elsSocketPath()),
          ...(readOnly ? { readOnly: true } : { hitl: mcpCardHitlAsk() }),
          ...(opts.allowWs?.length ? { allowedWorkspaces: opts.allowWs } : {}),
          ...(opts.allowPane?.length ? { allowedPanes: opts.allowPane } : {}),
        }),
        process.stdin,
        process.stdout,
        { readOnly },
      );
      process.exit(0);
    });
  side.command('acp').description('els as an ACP agent').command('serve')
    .description('Serve els over stdio ACP (line-delimited JSON-RPC): every prompt is one els do through the control door')
    .requiredOption('--pane <pane>', 'local pane id every prompt is typed into (required)')
    // The same one control door (§3.1): principal acp-session:<sessionId>, minted by the transport at session/new —
    // never taken from the prompt. Default deny via control-allow.json · -32001.
    .action(async (opts: { pane: string }) => {
      await elsAcpServe().serveElsAcpStdio(createControlledBackend({ stateDir: elsControlDir(), lookup: lookupLocalPane, inner: createSocketBackend(elsSocketPath()) }), opts.pane);
      process.exit(0);
    });
  const projectCmd = side.command('project').description('Onboard and inspect self-contained project spaces (1 coordinator + N hands)');
  projectCmd.command('add')
    .description('Onboard a git repository: create 1 space, 1 eln coordinator, N hands (default 2) with worktrees/branches and federation.yaml')
    .argument('<repo>', 'path to the local git repository')
    .option('--name <name>', 'project / space name override (defaults to repository directory name)')
    .option('--hands <n>', `number of hand tabs to provision (default ${defaultProjectHandCount()})`, String(defaultProjectHandCount()))
    .option('--runtime <runtime>', `hand runtime (${PROJECT_HAND_RUNTIMES.join('|')})`, 'eln')
    .option('--base <branch>', 'base git branch/ref for hand worktrees')
    .option('--config <path>', 'target federation.yaml path (defaults to <repo>/.elanous/federation.yaml)')
    .option('--dry-run', 'validate plan and YAML without creating worktrees or writing files')
    .option('--json', 'print machine-readable JSON result')
    .action((repo: string, opts: { name?: string; hands: string; runtime: string; base?: string; config?: string; dryRun?: boolean; json?: boolean }) => {
      const hands = Number.parseInt(opts.hands, 10);
      if (!Number.isSafeInteger(hands) || hands < 1) {
        process.stderr.write(`els project add: --hands must be a positive integer (got ${JSON.stringify(opts.hands)})\n`);
        process.exit(2);
      }
      if (!isProjectHandRuntime(opts.runtime)) {
        process.stderr.write(`els project add: --runtime must be one of ${PROJECT_HAND_RUNTIMES.join('|')} (got ${JSON.stringify(opts.runtime)})\n`);
        process.exit(2);
      }
      const result = onboardProjectSpace({
        repoPath: repo,
        ...(opts.name ? { name: opts.name } : {}),
        hands,
        runtime: opts.runtime as ProjectHandRuntime,
        ...(opts.base ? { baseBranch: opts.base } : {}),
        ...(opts.config ? { configPath: opts.config } : {}),
        ...(opts.dryRun ? { dryRun: true } : {}),
      });
      if (opts.json) {
        process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
      } else {
        process.stdout.write(`project ${result.plan.spaceId}: coord=${result.plan.coordinatorSeat} hands=${result.plan.hands.map((h) => `${h.seatId}(${h.runtime})`).join(', ')} config=${result.plan.configPath}\n`);
      }
      process.exit(0);
    });
  projectCmd.command('list')
    .description('List onboarded project spaces from a federation.yaml file')
    .requiredOption('--config <path>', 'path to federation.yaml')
    .option('--json', 'print machine-readable JSON')
    .action((opts: { config: string; json?: boolean }) => {
      const projects = listOnboardedProjects(opts.config);
      if (opts.json) {
        process.stdout.write(`${JSON.stringify(projects, null, 2)}\n`);
      } else {
        for (const p of projects) process.stdout.write(`${p.spaceId}\tcoord=${p.coordinator}\thands=${p.hands.join(',')}\trepo=${p.repoPath}\n`);
      }
      process.exit(0);
    });
  side.command('hook-state')
    .description('Ingest Claude Code hook (stdin) or Codex CLI notify payload and emit structured state to els')
    .requiredOption('--source <source>', 'hook source: claude | codex')
    .argument('[payload]', 'JSON payload (for Codex notify argv; omitted reads stdin)')
    .action(async (payloadArg: string | undefined, opts: { source: string }) => {
      const source = opts.source.trim().toLowerCase();
      if (source !== 'claude' && source !== 'codex') {
        process.stderr.write(`els hook-state: unsupported source ${JSON.stringify(opts.source)} (expected claude|codex)\n`);
        process.exit(2);
      }
      const raw = payloadArg !== undefined ? payloadArg : await readPipedStdin();
      await emitCliHookState({ source: source as CliHookSource, payload: raw });
      process.exit(0);
    });
  // Internal SSH bridge: the remote host still resolves its own state root and owns the PTY.
  side.command('_wake-request', { hidden: true }).action(async () => {
    try {
      // Piped-only read: a non-piped (TTY or never-closing) stdin returns immediately with empty input instead of blocking fd0 forever (stdin-timeout ledger in readPipedStdin).
      const raw = await readPipedStdin();
      if (Buffer.byteLength(raw) > 65536) throw new Error('wake request too large');
      const r = JSON.parse(raw) as Record<string, unknown>;
      let request: ElsRequest;
      if (r.op === 'ls') request = { op: 'ls' };
      else if (r.op === 'status' && typeof r.pane === 'string') request = { op: 'status', pane: r.pane };
      else if (r.op === 'send-verified' && typeof r.pane === 'string' && typeof r.text === 'string')
        request = { op: 'send-verified', pane: r.pane, text: r.text, requireEmpty: true };
      else throw new Error('invalid wake request');
      process.stdout.write(JSON.stringify(await requestEls(elsSocketPath(), request)) + '\n');
    } catch (error) { process.stdout.write(JSON.stringify({ exitCode: 1, message: `els wake request: ${error instanceof Error ? error.message : String(error)}` }) + '\n'); }
  });
  side.command('up').description('Review and apply a workspace declaration after terminal confirmation')
    .action(async () => {
      try {
        const declaration = readWorkspaceFile(process.cwd(), homedir());
        for (const warning of declaration.warnings) process.stderr.write(`${warning}\n`);
        if (!declaration.config) { process.stderr.write(`${declaration.errors.join('\n')}\n`); process.exitCode = 2; return; }
        if (!declaration.path) process.stdout.write(`No workspace.yaml — using defaults (one space: ${declaration.defaultSpace}, this folder).\n`);
        else process.stdout.write(`workspace.yaml: ${declaration.path} (sha ${createHash('sha256').update(declaration.text).digest('hex').slice(0, 8)})\n`);
        adoptOwnerCredential();
        const config: WorkspaceConfig = declaration.config;
        const opened = new Set<string>();
        const fed = Object.values(config.seats).some(seat => seat.host !== 'local' && seat.tab !== false)
          ? federation() : undefined;
        const result = await workspaceUp(config, {
          request: request => requestEls(elsSocketPath(), request),
          ...(fed ? { listRemote: () => fed.list() } : {}),
          confirm: askHitlOnTerminal(HITL_TIMEOUT_MS),
          print: text => process.stdout.write(text),
          open: async (id, space, launch) => {
            const seat = config.seats[id]!;
            const r = await openSeat(id, resolveSeatStateRoot(), request => requestEls(elsSocketPath(), request), {
              ws: space,
              expectedRuntime: seat.runtime,
              expectedCwd: seat.cwd,
              ...(launch ? { title: launch.title, declaration: launch.seat } : {}),
            });
            if (r.exitCode === 0) opened.add(id.toUpperCase());
            return r;
          },
          openRemote: async (host, space, seat, launch) => {
            const target = fed?.newTarget(`${host}/${space}`);
            if (!fed || !target) return { exitCode: 1, message: `els new: host ${host} is not registered in els/hosts.json` };
            const r = await fed.new(target, { ws: space, cwd: seat.cwd, command: launch.command, title: launch.title, uniqueSeat: seat.id }, 'els-up');
            if (r.exitCode === 0) opened.add(seat.id.toUpperCase());
            return r;
          },
        });
        await syncSeatRegistry(opened);
        if (result.exitCode === 0) process.stdout.write(`${result.message}\n`);
        else process.stderr.write(`${result.message}\n`);
        process.exitCode = result.exitCode;
      } catch (error) { process.stderr.write(`els up: ${error instanceof Error ? error.message : String(error)}\n`); process.exitCode = 1; }
    });
  side.command('ls')
    .description('List workspaces, tabs and panes as JSON: this host and the hosts in els/hosts.json (a host that does not answer is listed as down)')
    .option('--json', 'JSON (always on for els ls)')
    .option('--local', 'ELS-SIDEBAR-INCREMENTAL: this host\'s local socket only — no federation fan-out (the automatic callers use this)')
    .option('--older', 'only panes older by self-reported, unauthenticated build and desired SHA')
    .option('--state <states>', `only panes in these seat states, comma separated (${SEAT_STATES.join(', ')})`)
    .option('--ws <workspace>', 'only panes of this workspace')
    .action(async (opts: { local?: boolean; older?: boolean; state?: string; ws?: string }) => {
      const states = opts.state === undefined ? undefined : parseStateFilter(opts.state);
      if (states && !states.ok) { process.stderr.write(`${states.message}\n`); process.exitCode = 2; return; }
      // ELS-SIDEBAR-INCREMENTAL: `--local` answers from this host's els socket alone — no CLI boot cost on the
      // federation hosts, no fan-out wait. The full listing stays the default for a person at a terminal.
      const listedRaw = opts.local
        ? await requestEls(elsSocketPath(), { op: 'ls' })
        : await federation().list();
      // REMOTE-PANE-SIZE: each pane carries its PTY size; the viewer's own area rides along so a mismatch is obvious.
      const terminal = viewerTerminal();
      const answer = listedRaw.exitCode === 0 && terminal
        ? { ...listedRaw, message: JSON.stringify({ viewer: { terminal, paneArea: viewerPaneArea(terminal) }, ...(JSON.parse(listedRaw.message) as object) }, null, 2) }
        : listedRaw;
      if (answer.exitCode !== 0) { emit(answer); return; }
      const listed = JSON.parse(answer.message) as { panes: { build?: { age?: string }; workspace?: unknown; ws?: unknown; status?: unknown }[]; notice?: string;
        hosts?: { name: string; reach: string }[]; hqCoordinatorSeat?: unknown; workspaces?: { id?: unknown; name?: unknown; coordinatorSeat?: unknown }[]; loops?: { workspace?: unknown; status?: unknown }[] };
      // Counts describe the full listing even when a view filter is applied; unreachable hosts are not reported as empty.
      const countedHosts = listed.hosts?.filter(host => host.reach !== 'down').map(host => host.name) ?? [];
      Object.assign(listed, { buildCounts: countTabBuilds(listed.panes as UpdatePane[], desiredSha(), countedHosts) });
      // LOOP-AGENT-SPACE · LOOP-TAB-PARITY: loop agents as kind=loop rows with seat-parity status (WORKING/IDLE) & lastTurn
      Object.assign(listed, await loopRowsForListing(listed));
      if (!opts.older && !states && opts.ws === undefined) { emit({ ...answer, message: JSON.stringify(listed, null, 2) }); return; }
      if (opts.older) {
        listed.notice = '자체 보고 · 미인증: 배포 또는 제어의 신뢰 판단에 사용 금지';
        listed.panes = listed.panes.filter((row) => row.build?.age === 'older');
      }
      // SEAT-STATE-ENUM pull: codes only (pane.status.state), across every space unless --ws; a sub-coordinator sees its own spaces.
      if (states || opts.ws !== undefined) {
        const scope = states ? viewerSpaces((() => { try { return detectSeatTui(process.cwd())?.seat ?? null; } catch { return null; } })(), listed) : undefined;
        if (scope && opts.ws !== undefined && !scope.includes(opts.ws)) {
          process.stderr.write(`els ls --ws ${opts.ws}: outside this coordinator's spaces (${scope.join(', ')})\n`); process.exitCode = 1; return;
        }
        const filterOpts = { ...(states ? { states: states.states } : {}), ...(opts.ws !== undefined ? { ws: opts.ws } : {}), ...(scope ? { scope } : {}) };
        listed.panes = filterPanesBySeatState(listed.panes, filterOpts);
        if (listed.loops) listed.loops = filterPanesBySeatState(listed.loops, filterOpts);
      }
      emit({ ...answer, message: JSON.stringify(listed, null, 2) });
    });
  // SEAT-STATE-ENUM pull: one table of seat codes. A sub-coordinator sees its own spaces by default; OP / HQ every space.
  side.command('status-board')
    .description('One table of seats: seat, state, reason, since, model (a space coordinator sees its own spaces; OP every space)')
    .option('--ws <workspace>', 'only this space (HND = every host\'s hands)')
    .option('--host <host>', 'only panes running on this host')
    .option('--json', 'the filtered panes as JSON')
    .option('--vm-pressure-simulation <path>', 'show a read-only simulated VM-pressure database')
    .action(async (opts: { ws?: string; host?: string; json?: boolean; vmPressureSimulation?: string }) => {
      const answer = await federation().list();
      if (answer.exitCode !== 0) { emit(answer); return; }
      const listed = JSON.parse(answer.message) as { panes: { workspace?: unknown; ws?: unknown; status?: unknown }[]; hqCoordinatorSeat?: unknown;
        workspaces?: { id?: unknown; name?: unknown; coordinatorSeat?: unknown }[] };
      const scope = viewerSpaces((() => { try { return detectSeatTui(process.cwd())?.seat ?? null; } catch { return null; } })(), listed);
      if (scope && opts.ws !== undefined && !scope.includes(opts.ws)) {
        process.stderr.write(`els status-board --ws ${opts.ws}: outside this coordinator's spaces (${scope.join(', ')})\n`); process.exitCode = 1; return;
      }
      // HND-ONE-SPACE (대표 12-02): a pool hand's space is HND on every host — the host is a column (and --host a filter), not a space.
      const handsSpace = liveHandsSpace();
      const panes = filterPanesBySeatState(listed.panes, { ...(opts.ws !== undefined ? { ws: opts.ws } : {}), ...(scope ? { scope } : {}), ...(opts.host !== undefined ? { host: opts.host } : {}), ...(handsSpace ? { hands: handsSpace } : {}) })
        .map((pane) => ({ ...pane, space: boardSpaceOf(pane, handsSpace) }));
      // STATUS-BOARD-STALL-VISIBLE (0.4.3 P0): shared pure verdict with `els dump`.
      let stalledHands: import('../els/pane-stall.js').StallSummary | null = null;
      try {
        const { collectStalledPanes, readMaintenanceHosts } = await import('../els/pane-stall.js');
        const { readDumpPolicy } = await import('../els/dump.js');
        const { seatStateRoot } = await import('../loop-agent/bodies/run-lifecycle-shared.js');
        const maintenanceHosts = readMaintenanceHosts(join(seatStateRoot(), 'RES'), join(getElanousConfigDir(), 'config.json'));
        stalledHands = await collectStalledPanes(panes as unknown as import('../els/pane-stall.js').PaneActivityRow[], async (address) => {
          const frame = await federation().frame(address);
          return frame.ok ? { ok: true as const, text: frame.plain } : { ok: false as const, error: frame.error };
        }, { now: Date.now(), staleMin: readDumpPolicy().staleMin, maintenanceHosts });
      } catch { stalledHands = null; }
      // HAND-RAISE-LADDER — the Federation Board line: open ✋ per level with age (fail-soft: no ledger → no line).
      let hands: string | null = null;
      // HAND-RAISE-SEMANTICS ④ — the holder of each seat's open ✋ (latest) for the «막힌 자리» line (same source as the ✋ board).
      const handRung = new Map<string, string>();
      try {
        const ladderModule = await import('../msg/hand-raise-ladder.js');
        const { defaultMsgStorePath, openMsgStoreReadOnly } = await import('../msg/msg-store.js');
        const store = openMsgStoreReadOnly(defaultMsgStorePath());
        try {
          const ladder = ladderModule.loadFederationLadder();
          hands = ladderModule.handBoardLine(ladderModule.handBoardLevels(store, { now: Date.now(), ladder }));
          for (const hand of ladderModule.openHands(store, { now: Date.now(), ladder })) handRung.set(hand.blockedSeat.toUpperCase(), hand.receiver);
        } finally { store.close(); }
      } catch { hands = null; }
      const blocked = blockedSeatsLine(blockedSeatsSummary(panes as Parameters<typeof blockedSeatsSummary>[0], Date.now(), (seat) => handRung.get(seat.toUpperCase())));
      // STUCK-HAND-DETECTION ⓐ — «✋ 막힌 손 N · 주인 OP n · 최장 HAND-07 42분 · 미관측 n» (✋ ledger ⊕ work blocks ⊕ hand screens,
      // remote hosts included · fail-soft: no line).
      let stuckHands: string | null = null;
      try { stuckHands = (await (await import('../kit/stuck-hands/live.js')).liveStuckHands()).line; } catch { stuckHands = null; }
      // SPACE-ADVISOR — «🧭 TC-ADV 30m — resolved n · recommended n · TC-picked n · auto n · escalated n · TC ✋ open n» (fail-soft).
      let advisor: string | null = null;
      try { advisor = (await import('../steward/space/advisor.js')).liveAdvisorBoardLines(Date.now()); } catch { advisor = null; }
      // FEDERATION HAND POOL — «🤝 Hand pool — idle n · working n (lent …) · close? …» (fail-soft: no ledgers → no line).
      let handPool: string | null = null;
      try {
        const poolLive = await import('../seat/hand-pool-live.js');
        const { handPoolBoardLine } = await import('../seat/hand-pool.js');
        handPool = handPoolBoardLine(await poolLive.liveHandPool({ panes: listed.panes }), Date.now());
      } catch { handPool = null; }
      // RESOURCE-OPT-HOURLY — the Federation Board line of the last hourly assignment table (fail-soft: none yet → no line).
      let resourceOpt: string | null = null;
      try {
        const gate = await import('../resource-opt/assignment-gate.js');
        resourceOpt = gate.resourceOptBoardLine(gate.readResourceOptRecord(gate.resourceOptDir()));
      } catch { resourceOpt = null; }
      // COND-WATCH — «watches open n · satisfied/h · reply-waits n» from the waker files (fail-soft: no files → zeros).
      let watches: string | null = null;
      try {
        const cw = await import('../commitment/condition-watch.js');
        const { defaultWakersRoot } = await import('../msg/self-timer-watch.js');
        watches = cw.watchBoardLine(cw.watchBoardCounts(cw.readAllWakers(defaultWakersRoot()), Date.now()));
      } catch { watches = null; }
      // GUARDIAN-FINDINGS-VISIBLE — «🛡 Guardian (shadow) — n critical · n warn: …» from the patrol state (fail-soft: no tick → no line).
      let guardian: string | null = null;
      try {
        const run = await import('../res-policy/patrol-run.js');
        const { guardianBoardLine } = await import('../res-policy/shadow-cards.js');
        guardian = guardianBoardLine(run.readPatrolState(run.patrolStatePath()), new Date());
      } catch { guardian = null; }
      // WATCHER-HEARTBEAT — «👁 Watchers — n ok · DEAD …» (fail-soft: no beats → no line).
      let watchers: string | null = null;
      try {
        const hb = await import('../kit/heartbeat/index.js');
        const { defaultSourceHead } = await import('./watch-cli.js');
        watchers = hb.watchersBoardLine(hb.judgeWatchers(hb.readBeats(), new Date(), defaultSourceHead()));
      } catch { watchers = null; }
      // RECIPE-BOOK — the recipe for the board's stuck states (graphs/recipes · signal status-board:<STATE reason>) · fail-open.
      let recipe = '';
      try {
        const { recipeHintLine } = await import('../kit/recipe-book/index.js');
        const { parsePaneSeatStatus } = await import('../els/seat-status.js');
        recipe = recipeHintLine(panes.flatMap((p) => { const st = parsePaneSeatStatus((p as { status?: unknown }).status); return st ? [{ source: 'status-board' as const, value: `${st.state} ${st.reason ?? ''}` }] : []; }));
      } catch { recipe = ''; }
      // JUDGE-LOAD-EFFECT-MEASURE (M7) — always show weekly judge-load comparison (this week vs previous week; unknown stays null/미확보, never 0).
      let judgeWeekly: import('../kit/judge-weekly/weekly-board.js').JudgeWeeklyComparison | null = null;
      let judgeWeeklyLines: string[] = [];
      try {
        const wb = await import('../kit/judge-weekly/weekly-board.js');
        judgeWeekly = wb.readJudgeWeeklyComparison(effectiveInstanceRoot());
        judgeWeeklyLines = wb.formatJudgeWeeklyBoardLines(judgeWeekly);
      } catch {
        judgeWeekly = null;
        judgeWeeklyLines = ['⚖ 판정국 주간 효과(M7) [미확보] — 비교값 미산출 (판정 기록 조회 실패)'];
      }
      // Simulation is strictly opt-in and read-only; it never replaces live guardian data.
      const vmPressureSimulation = opts.vmPressureSimulation === undefined ? null
        : (await import('../res-policy/vm-pressure-board.js')).simulatedPressureBoard(opts.vmPressureSimulation);
      const boardTail = [blocked, ...(stalledHands ? [stalledHands.summaryLine, ...stalledHands.lines] : ['⚠ 멈춤 상태 미관측 (상태판 읽기 실패)']), ...(stuckHands ? [stuckHands] : []), ...(recipe ? [recipe] : []), ...(watchers ? [watchers] : []), ...(hands ? [hands] : []), ...(advisor ? [advisor] : []), ...(handPool ? [handPool] : []), ...(resourceOpt ? [resourceOpt] : []), ...(watches ? [watches] : []), ...(guardian ? [guardian] : []), ...(vmPressureSimulation ? [vmPressureSimulation] : []), ...judgeWeeklyLines];
      process.stdout.write(opts.json ? `${JSON.stringify({ panes, blocked, ...(stalledHands ? { stalledHands } : { stalledHandsUnavailable: true }), ...(stuckHands ? { stuckHands } : {}), ...(hands ? { hands } : {}), ...(advisor ? { advisor } : {}), ...(handPool ? { handPool } : {}), ...(resourceOpt ? { resourceOpt } : {}), ...(watches ? { watches } : {}), ...(guardian ? { guardian } : {}), ...(vmPressureSimulation ? { vmPressureSimulation } : {}), judgeWeekly }, null, 2)}\n` : `${[...statusBoardLines(panes, Date.now(), { ...(handsSpace ? { hands: handsSpace } : {}) }), ...boardTail].join('\n')}\n`);
    });
  // SEAT-INPLACE-UPDATE (대표 11-25): rail chains move one seat to the current install in its own pane — no `els pane close`
  // / `els new`. The seat-control migrate door waits for the turn boundary, then the TUI execs itself (same pid · same
  // pane · same session); the TUI's own in-place watcher carries the draft, queued lines and notices across.
  side.command('update-seat <seat>').description('Move one seat to the current install in place (same pane, same session) at its next turn boundary')
    .option('--in-place', 'required: in-place is the only mode (no pane close/new)')
    .action(async (seat: string, opts: { inPlace?: boolean }) => {
      if (!opts.inPlace) { process.stderr.write('els update-seat: pass --in-place (the pane is never closed)\n'); process.exitCode = 2; return; }
      // SEAT-UPDATE-HOLD-KNOB: while the hold ledger is on, a single-seat move is refused before it starts.
      const hold = readSeatUpdateHold(elanousStateRoot());
      if (hold) { process.stderr.write(`els update-seat: blocked by ${seatUpdateHoldLine(hold)}\n`); process.exitCode = 2; return; }
      const result = await runSeatControl(seat.toUpperCase(), 'migrate', {
        // CLAUDE-OP-PROXY-IDENTITY — ELANOUS_TRACK=CLAUDE-OP from the verified proxy session acts as OP (audited · noticed).
        sender: proxyAwareSender('update-seat', seat.toUpperCase(), () => detectSeatTui(process.cwd())?.seat ?? null),
        rows: listPtyManifestRowsStrict,
        send: (id, action, payload, options) => requestRemotePtyControl(id, action, payload, options),
        stampSeat: stampPtyManifestSeat,
      });
      debug.log('els', 'els.update-seat', { seat: seat.toUpperCase(), status: result.status, reason: (result as { reason?: string }).reason ?? null });
      process.stdout.write(`${JSON.stringify(result)}\n`);
      if (result.status !== 'success') process.exitCode = 1;
    });
  side.command('update-all').description('Catch up registered ELS hosts to desiredSha, migrate seat tabs at their turn boundary, and print one result row per tab')
    .option('--background', 'Queue a rail migration for the update graph')
    .option('--local-only', 'SSH child: only this host; do not fan out')
    .option('--only-tabs <json>', 'SSH child: exact local tab addresses for this seat step')
    .option('--json', 'emit a machine-readable result for the pinned SSH parent')
    .option('--expected-desired <sha>', 'require the SSH parent-approved exact desired commit')
    .option('--grant-standing [note]', 'one-time policy: after one terminal approval, OP migrations no longer ask once the published build is installed on this host')
    .option('--revoke-standing', 'remove the standing approval; OP migrations ask on the terminal again')
    .action(async (opts: { background?: boolean; localOnly?: boolean; onlyTabs?: string; json?: boolean; expectedDesired?: string; grantStanding?: string | boolean; revokeStanding?: boolean }) => {
      let onlyTabs: string[] | undefined;
      if (opts.onlyTabs !== undefined) {
        try {
          const value: unknown = JSON.parse(opts.onlyTabs);
          if (!opts.localOnly || !Array.isArray(value) || value.some(v => typeof v !== 'string' || !v)) throw new Error('invalid selection');
          onlyTabs = value;
        } catch { process.exitCode = 1; process.stderr.write('els update-all: --only-tabs requires --local-only and a JSON string array\n'); return; }
      }
      // CLAUDE-OP-PROXY-IDENTITY — ELANOUS_TRACK=CLAUDE-OP from the verified proxy session acts as OP (audited · noticed).
      const sender = opts.revokeStanding || opts.grantStanding !== undefined ? () => detectSeatTui(process.cwd())?.seat ?? null
        : proxyAwareSender('update-all', opts.localOnly ? 'local' : 'all hosts', () => detectSeatTui(process.cwd())?.seat ?? null);
      const standingPath = standingApprovalPath(elanousStateRoot());
      if (opts.revokeStanding) {
        revokeStandingApproval(standingPath);
        debug.log('els', 'els.update-all standing-revoked', {});
        process.stdout.write('Standing approval removed. OP migrations ask on the terminal again.\n');
        return;
      }
      if (opts.grantStanding !== undefined) {
        if (process.stdin.isTTY !== true) { process.stderr.write('els update-all --grant-standing: run this in a terminal; the grant needs one approval\n'); process.exitCode = 1; return; }
        const answer = await askHitlOnTerminal(HITL_TIMEOUT_MS)('Grant standing approval: OP may migrate seats without asking once the published build is installed on this Mac. Grant? [y/N] ');
        if (answer !== 'approve') { process.stderr.write('els update-all --grant-standing: not granted\n'); process.exitCode = 1; return; }
        const record = { grantedBy: 'CEO' as const, grantedAt: new Date().toISOString(), ...(typeof opts.grantStanding === 'string' ? { note: opts.grantStanding } : {}) };
        writeStandingApproval(standingPath, record);
        debug.log('els', 'els.update-all standing-granted', record);
        process.stdout.write(`Standing approval granted at ${record.grantedAt}.\n`);
        return;
      }
      if (opts.background) {
        const seat = sender(), target = desiredSha();
        if (seat !== 'OP' || !target || !/^[a-f0-9]{40}$/i.test(target)) throw Error('Background migration requires OP and a desired build');
        const { fileWaveIo } = await import('../els/update-all-wave.js');
        fileWaveIo(elanousStateRoot()).enqueue(seat, target);
        process.stdout.write('Tab migrations queued for idle turns\n');
        return;
      }
      // SEAT-UPDATE-HOLD-KNOB: while the hold ledger is on, no move starts — neither this host's tabs
      // (the graph's migrate step also honours the hold for the tick that resumes a waiting wave) nor the
      // remote fan-out. Standing approvals are untouched: they are not moves.
      const hold = readSeatUpdateHold(elanousStateRoot());
      if (hold) { process.stderr.write(`els update-all: blocked by ${seatUpdateHoldLine(hold)}\n`); process.exitCode = 2; return; }
      const approvedTarget = opts.expectedDesired ?? (sender() === 'OP' ? desiredSha() : undefined);
      if (opts.localOnly) {
        // The SSH child (one host · its parent's remote node) keeps the in-process engine: it is a transport of the graph's
        // remote node, not an orchestrator of its own.
        await runLocalOnlyUpdateAll({ sender, approvedTarget, json: opts.json === true, onlyTabs });
        return;
      }
      // UPDATE-ALL-GRAPH (대표 12-01 09:4x «update all 도 그래프러너로»): this command is a thin door — it resolves the actor and the
      // terminal approval (the only two things that need this terminal), launches graphs/triggers/els-update-all.yaml and
      // prints the same summary and table from the wave ledger. Seats still at their turn boundary stay in the ledger; the
      // graph's own trigger resumes them (a rail timeout no longer loses them).
      const { launchUpdateAllGraph } = await import('../els/update-all-graph-door.js');
      const out = await launchUpdateAllGraph({
        sender, approvedTarget,
        askTerminal: updatePreviewAsk(approvedTarget),
        runGraph: async (path, options) => (await import('../graph-runner/runner.js')).runGraph(path, options),
      });
      if (out.stderr) process.stderr.write(out.stderr);
      if (out.stdout) process.stdout.write(out.stdout);
      if (out.rc !== 0) process.exitCode = out.rc;
    });
  // SEAT-UPDATE-HOLD-KNOB — 자리·손 탭 판 이동(inplace-update · update-all) 을 잠시 막는 1급 손잡이(hold):
  // 깨진 판이 깔렸을 때 이동을 차단하고 사유·기한·주인을 원장에 남긴다. 기한이 지나면 읽는 순간 해제된다.
  side.command('update-hold <action>').description('Block seat/hand tab moves (els update-seat · els update-all) while a broken build is out — reason · until · owner ledger, auto-released at the deadline')
    .option('--reason <text>', 'with `on`: why moves are blocked (required — the ledger is the reason)')
    .option('--until <iso>', 'with `on`: when the hold auto-releases (ISO instant with timezone, ≤ 24 h out)')
    .option('--owner <seat>', 'who set the hold (defaults to this seat)')
    .option('--json', 'emit the hold row as JSON')
    .action(async (action: string, opts: { reason?: string; until?: string; owner?: string; json?: boolean }) => {
      const stateRoot = elanousStateRoot();
      if (action === 'on') {
        try {
          const hold = writeSeatUpdateHold(stateRoot, { reason: opts.reason, until: opts.until ?? '', owner: opts.owner ?? process.env.ELANOUS_TRACK ?? process.env.USER ?? 'unknown' });
          debug.log('els', 'els.update-hold on', { reason: hold.reason, until: hold.until, owner: hold.owner });
          process.stdout.write(opts.json ? `${JSON.stringify(hold)}\n` : `${seatUpdateHoldLine(hold)}\n`);
        } catch (e) { process.stderr.write(`els update-hold on: ${e instanceof Error ? e.message : String(e)}\n`); process.exitCode = 2; }
        return;
      }
      if (action === 'off') { const cleared = clearSeatUpdateHold(stateRoot); debug.log('els', 'els.update-hold off', {}); process.stdout.write(cleared ? 'seat-update-hold cleared — seat tab moves allowed\n' : 'no seat-update-hold\n'); return; }
      if (action === 'status') {
        const now = readSeatUpdateHold(stateRoot);
        debug.log('els', 'els.update-hold status', { held: !!now });
        process.stdout.write(opts.json ? `${JSON.stringify(now)}\n` : now ? `${seatUpdateHoldLine(now)}\n` : 'no seat-update-hold — seat tab moves allowed\n');
        return;
      }
      process.stderr.write('els update-hold: action must be on · off · status\n'); process.exitCode = 2;
    });
  const createPane = async (opts: { ws?: string; cwd?: string; title?: string; raw?: boolean; host?: string }, command: string[], herdrShape: boolean): Promise<void> => {
    const hint = misplacedOptionHint({ ...opts, command });
    if (hint) { emit({ exitCode: 2, message: hint }); return; }
    // `els new --host hostb[/ws] -- …` (stage 5): only the explicit flag names a remote host — the words after -- are
    // always the command, even when the first one happens to equal a registered host name.
    const fed = federation();
    if (opts.host !== undefined && opts.host !== elsHostName() && !fed.newTarget(opts.host)) {
      emit({ exitCode: 2, message: `els new: host ${opts.host} is not registered in els/hosts.json` }); return;
    }
    const target = opts.host !== undefined && opts.host !== elsHostName() ? fed.newTarget(opts.host) : undefined;
    const args = withNewDefaults({ ...opts, ...(target?.ws ? { ws: target.ws } : {}), command }, process.env, process.cwd());
    const terminal = target ? viewerTerminal() : undefined;
    const answer = await fed.new(target, { ws: args.ws, cwd: args.cwd, command: args.command, ...(args.title ? { title: args.title } : {}),
      ...(terminal ? { size: viewerPaneArea(terminal) } : {}) },
      process.env.ELANOUS_TRACK || process.env.ELANOUS_SEAT || 'unknown');
    if (answer.exitCode === 0 && !target) {
      const createdSeat = createdSeatFromNewAnswer(answer.message);
      if (createdSeat) {
        const synced = await syncSeatRegistry(new Set([createdSeat]));
        if (!synced.ok) {
          emit({ exitCode: 1, message: `els new: pane created for ${createdSeat}, but seat registry sync failed: ${synced.reason ?? 'unknown failure'}; pane=${answer.message}` });
          return;
        }
      }
    }
    if (answer.exitCode === 0 && herdrShape) { emit({ exitCode: 0, message: JSON.stringify(herdrCreated(JSON.parse(answer.message)), null, 2) }); return; }
    emit(answer);
  };
  side.command('new')
    .description('Open a pane: the server spawns a PTY and records ws/tab/pane + cwd in the journal. No command → $SHELL, no --cwd → this folder, no --ws → the folder name. Options go BEFORE --')
    .option('--ws <name>', 'workspace name (created if missing; default: the folder name)')
    .option('--cwd <folder>', 'pane working directory (restored after restart; default: the current folder)')
    .option('--title <title>', 'tab/pane title')
    .option('--raw', 'run the words after -- exactly as given (skip the «options go before --» check)')
    .option('--host <name>', 'open the pane on a registered host (els/hosts.json) instead of this one')
    .argument('[command...]', 'command after -- (default: $SHELL)')
    .action((command: string[] = [], opts: { ws?: string; cwd?: string; title?: string; raw?: boolean; host?: string }) => createPane(opts, command, false));
  registerFanoutCommands(side, { emit, stateRoot: elanousStateRoot, childStateEnv: (root) => ({ ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: stateDirSourceForChild(root) }), close: (pane) => federation().close(pane, process.env.ELANOUS_TRACK || process.env.ELANOUS_SEAT || 'unknown') });
  // ELS-CHANNEL P0: typed messages between tiles (the server stamps the sender from the pane credential).
  registerChannelCommands(side, { emit });
  // RELEASE-BOARD: `els open release-board [<v>]` opens the board in a new pane of this workspace.
  side.command('open <board> [version]').description('Open a board in a new pane: release-board')
    .action((board: string, version: string | undefined) => {
      if (board !== 'release-board') { emit({ exitCode: 2, message: `els open: unknown board «${board}» — one of: release-board` }); return; }
      return createPane({ title: 'Release Board' }, ['elanous', 'release', 'graph', 'board', ...(version ? [version] : [])], false);
    });
  // LOOP-AGENT-SPACE (대표 11-30 08:2x): a loop agent's live view tab in its space — recorded so the loop-tabs reconciler (`eln loop
  // trigger tabs` · every els start and rail) reopens it after a restart. Title = its mail address (COS · GUARDIAN · DSP).
  const loopCmd = side.command('loop').description('Loop agents in els: open <agent> [--ws W] (its live view tab in its space · restored after a restart) · close <agent> · ls (the kind=loop rows)');
  loopCmd.command('ls').description('Loop agents as rows: space · state (alive · stalled · never · off) · last tick age · unread · view tab').option('--ws <space>', 'only this space')
    .action(async (opts: { ws?: string }) => {
      const listed = await federationListing();
      const rows = await loopRowsForListing(listed ?? {});
      if ('loopsError' in rows) { emit({ exitCode: 1, message: `els loop ls: ${rows.loopsError}` }); return; }
      const shown = (rows.loops as Array<Record<string, unknown>>).filter((row) => opts.ws === undefined || row.workspace === opts.ws);
      emit({ exitCode: 0, message: JSON.stringify(shown, null, 2) });
    });
  loopCmd.command('open <agent>').description('Open (or keep) the live view tab of a loop agent (id · mail address · old address) in its space (agent.yaml space: · else its L0 seat\'s) or --ws')
    .option('--ws <space>', 'the els space for this open only (default: the agent\'s membership) — the next rail moves it back to the derived space (RNR-LEDGER-SYNC-TC-SPACE)')
    .action(async (agent: string, opts: { ws?: string }) => {
      const lv = await import('../loop-agent/v3/loop-view.js');
      const { cardsRoot } = await import('../loop-agent/card.js');
      const { loadOrgMap } = await import('../org/org-map.js');
      // OP-ELAN-VIEW: an organ (OP · op-organ) opens its organ tab «★ <title>» — heading its space's group in the left list.
      const ov = await import('../loop-agent/v3/organ-view.js');
      let organ: import('../loop-agent/v3/organ-view.js').OrganViewDecl | null = null;
      try { organ = ov.findOrganView(ov.loadOrganViewPolicy(), agent); } catch (error) { process.stderr.write(`els loop open: organ-view policy refused — ${error instanceof Error ? error.message : String(error)}\n`); }
      if (organ) {
        const ws = opts.ws ?? organ.space;
        const stateRoot = effectiveInstanceRoot();
        const listing = (await federationListing()) ?? { panes: [], workspaces: [] };
        const root = resolvePath(import.meta.dir, '../..');
        const currentBin = join(currentTriggerRoot(root), 'bin', 'elanous.mjs');
        const id = ov.organViewTarget(organ); const title = ov.organTabTitle(organ);
        const elsListing = listing as import('../loop-agent/v3/loop-view.js').ElsListing & { panes?: Array<import('../loop-agent/v3/loop-view.js').ElsPaneLike & { pane?: string }> };
        const plan = lv.planLoopViewTabs([{ agent: id, ws }], elsListing, new Map([[id, title]]), { currentBin });
        lv.writeLoopViewTab(stateRoot, { agent: id, open: true });
        for (const one of plan.close) {
          const closed = await requestEls(elsSocketPath(), cliRequest({ op: 'close-tab', tab: one.tab, confirmed: true }));
          if (closed.exitCode !== 0) process.stderr.write(`els loop open: close ${one.tab} refused — ${closed.message}\n`);
        }
        if (!plan.open.length) {
          const kept = lv.keptLoopViewPane(id, ws, elsListing, currentBin);
          const keptPane = kept?.pane ?? kept?.address?.split('/').pop();
          if (keptPane && insideElsPane(process.env, elsSocketPath())) await requestEls(elsSocketPath(), { op: 'seat-focus', pane: keptPane });
          emit({ exitCode: 0, message: `els loop open: ${title} already open in ${ws}${keptPane ? ` (${keptPane})` : ''}` });
          return;
        }
        // OP-ELAN-VIEW-FU: the organ tab runs in its seat folder (git_cwd) — the folder whose branch its header shows
        const cwd = organ.gitCwd && existsSync(organ.gitCwd) ? organ.gitCwd : root;
        return createPane({ ws, cwd, title }, [process.execPath, currentBin, 'loop', 'view', id, '--state-root', stateRoot], false);
      }
      const { elsLoopTabTitle } = await import('../loop-agent/organ-id.js');
      let target: ReturnType<typeof lv.resolveLoopTarget>;
      try { target = lv.resolveLoopTarget(cardsRoot(), agent, loadOrgMap().org); } catch (error) { emit({ exitCode: 2, message: `els loop open: ${error instanceof Error ? error.message : String(error)}` }); return; }
      const ws = opts.ws ?? target.member.space;
      const stateRoot = effectiveInstanceRoot();
      const listing = (await federationListing()) ?? { panes: [], workspaces: [] };
      const root = resolvePath(import.meta.dir, '../..');
      // LOOP-VIEW-NO-GARBAGE: one view per agent on this install — duplicates and views of an older install are closed here.
      const currentBin = join(currentTriggerRoot(root), 'bin', 'elanous.mjs');
      const elsListing = listing as import('../loop-agent/v3/loop-view.js').ElsListing & { panes?: Array<import('../loop-agent/v3/loop-view.js').ElsPaneLike & { pane?: string }> };
      const plan = lv.planLoopViewTabs([{ agent: target.decl.id, ws }], elsListing, new Map([[target.decl.id, elsLoopTabTitle(target.decl.address)]]), { currentBin });
      lv.writeLoopViewTab(stateRoot, { agent: target.decl.id, open: true });
      for (const one of plan.close) {
        const closed = await requestEls(elsSocketPath(), cliRequest({ op: 'close-tab', tab: one.tab, confirmed: true }));
        if (closed.exitCode !== 0) process.stderr.write(`els loop open: close ${one.tab} refused — ${closed.message}\n`);
      }
      if (!plan.open.length) {
        // Same agent opened twice → focus the existing view instead of a second pane (inside an els pane only).
        const kept = lv.keptLoopViewPane(target.decl.id, ws, elsListing, currentBin);
        const keptPane = kept?.pane ?? kept?.address?.split('/').pop();
        if (keptPane && insideElsPane(process.env, elsSocketPath())) await requestEls(elsSocketPath(), { op: 'seat-focus', pane: keptPane });
        emit({ exitCode: 0, message: `els loop open: ${target.decl.address} view tab already open in ${ws}${keptPane ? ` (${keptPane})` : ''}` });
        return;
      }
      return createPane({ ws, cwd: root, title: elsLoopTabTitle(target.decl.address) }, [process.execPath, currentBin, 'loop', 'view', target.decl.id, '--state-root', stateRoot], false);
    });
  loopCmd.command('close <agent>').description('Close a loop agent\'s view tab and forget it (no reopen after a restart)')
    .action(async (agent: string) => {
      const lv = await import('../loop-agent/v3/loop-view.js');
      const { cardsRoot } = await import('../loop-agent/card.js');
      let id: string;
      try { id = lv.resolveLoopTarget(cardsRoot(), agent).decl.id; } catch (error) { emit({ exitCode: 2, message: `els loop close: ${error instanceof Error ? error.message : String(error)}` }); return; }
      lv.writeLoopViewTab(effectiveInstanceRoot(), { agent: id, open: false });
      const listing = (await federationListing()) ?? { panes: [] };
      const tabs = [...new Set((listing.panes as Array<{ tab?: string; command?: string[]; state?: string }>).filter((p) => p.state !== 'exited' && lv.loopViewPaneAgent(p.command) === id && p.tab).map((p) => p.tab!))];
      for (const tab of tabs) await requestEls(elsSocketPath(), cliRequest({ op: 'close-tab', tab, confirmed: true }));
      emit({ exitCode: 0, message: `els loop close: ${id} · closed ${tabs.length} tab(s) · forgotten` });
    });
  // ELS-ZAXIS: z-axis overlays (floating elements over the els screen) — open obsidian|toast · close · ls.
  const overlayCmd = side.command('overlay').description('Floating elements over the els screen: open <element> · close <element|id> · ls');
  overlayCmd.command('ls').description('The overlay stack as JSON').action(() => ask({ op: 'overlay', action: 'list' }));
  overlayCmd.command('open <element> [text...]').description('Open obsidian (vault viewer), sidechat (quick LLM question popup), memo (note pad), files [dir] (file browser), term (popup terminal) or toast <text> over the screen')
    .option('--ws <workspace>', 'owner workspace id or name (default: shown in every workspace)')
    .option('--ttl <ms>', 'lifetime in ms (toast default 5000)')
    .option('--level <level>', 'toast level: info · success · warning · error')
    .action((element: string, text: string[], opts: { ws?: string; ttl?: string; level?: string }) => ask({ op: 'overlay', action: 'open', kind: element,
      ...(opts.ws ? { ws: opts.ws } : {}), ...(opts.ttl ? { ttlMs: Number(opts.ttl) } : {}),
      props: element === 'toast' ? { text: text.join(' '), ...(opts.level ? { level: opts.level } : {}) }
        : element === 'files' ? { dir: resolvePath(text[0] ?? process.cwd()) } : {} }));
  registerPopupTerminalCommands(side, { emit, hitlTimeoutMs: HITL_TIMEOUT_MS });

  overlayCmd.command('close <target>').description('Close the top layer of an element kind (obsidian · toast) or a layer id (ov…)')
    .action((target: string) => ask({ op: 'overlay', action: 'close', ...(/^ov\d+$/.test(target) ? { id: target } : { kind: target }) }));
  // ELS-POPUP-MOVE/RESIZE: nudge a layer by whole cells in a view of --cols × --rows (default: this terminal).
  for (const verb of ['move', 'resize'] as const) overlayCmd.command(`${verb} <target> <dx> <dy>`)
    .description(verb === 'move' ? 'Move a layer (element kind or ov id) by dx dy cells' : 'Grow/shrink a layer (bottom-right corner) by dw dh cells')
    .option('--cols <n>', 'view width (default: this terminal)').option('--rows <n>', 'view height without the status line (default: this terminal - 1)')
    .action((target: string, dx: string, dy: string, opts: { cols?: string; rows?: string }) => ask({ op: 'overlay', action: verb, dx: Number(dx), dy: Number(dy),
      view: { cols: Number(opts.cols ?? (process.stdout.columns || 120)), rows: Number(opts.rows ?? ((process.stdout.rows || 31) - 1)) },
      ...(/^ov\d+$/.test(target) ? { id: target } : { kind: target }) }));
  overlayCmd.command('key <id> <keys>').description('Send navigation keys to a layer (test/drive: j k enter back)')
    .action(async (id: string, keys: string) => {
      const listed = await requestEls(elsSocketPath(), { op: 'overlay', action: 'list' });
      const stack = listed.exitCode === 0 ? parseStack(JSON.parse(listed.message)) : undefined;
      const layer = stack?.layers.find((one) => one.id === id);
      if (!layer) { emit({ exitCode: 1, message: `els overlay key: no layer ${id}` }); return; }
      const reducer = elements().elementKeys()[layer.kind];
      const named: Record<string, string> = { enter: '\r', back: '\u007f', esc: '\u001b', down: 'j', up: 'k', space: ' ' };
      let current = layer;
      for (const word of keys.split(/[\s,]+/).filter(Boolean)) {
        const answer = reducer?.(current, named[word] ?? word);
        if (!answer || typeof answer !== 'object' || !('update' in answer)) continue;
        const done = await requestEls(elsSocketPath(), { op: 'overlay', action: 'update', id, props: answer.update });
        if (done.exitCode !== 0) { emit(done); return; }
        const next = parseStack(JSON.parse((await requestEls(elsSocketPath(), { op: 'overlay', action: 'list' })).message))?.layers.find((one) => one.id === id);
        if (next) current = next;
      }
      emit({ exitCode: 0, message: JSON.stringify({ id, props: current.props }) });
    });
  // ELS-ELEMENT-HOST (대표 11-26): any element (obsidian · sidechat · memo · …) as popup, tile or tab through ONE host.
  const elementCmd = side.command('element').description('Elements as popup · tile · tab: open <kind> [--as] · frame <kind|id> <frame> · workbench · host');
  elementCmd.command('open <kind>').description('Open an element (no --as = by terminal width: wide → tile, narrow → popup, very narrow → tab)')
    .option('--as <frame>', 'popup · tile · tab')
    .option('--ws <workspace>', 'owner workspace id or name (default: shown in every workspace)')
    .option('--key <key>', 'instance key (default: one per kind)')
    .action((kind: string, opts: { as?: string; ws?: string; key?: string }) => {
      const view = callerView();
      return ask({ op: 'overlay', action: 'open', kind, props: {}, ...(opts.as ? { frame: opts.as } : {}), ...(!opts.as && view ? { view } : {}),
        ...(opts.ws ? { ws: opts.ws } : {}), ...(opts.key ? { key: opts.key } : {}) });
    });
  elementCmd.command('frame <target> <frame>').description('Switch an open element (kind or ov id) to popup · tile · tab · next — its state is kept')
    .action((target: string, frame: string) => ask({ op: 'overlay', action: 'frame', frame, ...(/^ov\d+$/.test(target) ? { id: target } : { kind: target }) }));
  elementCmd.command('workbench').description('Workbench preset: obsidian · files · terminal · sidechat as a 2x2 tile grid on the right (eln stays on the left)')
    .option('--ws <workspace>', 'owner workspace id or name')
    .action((opts: { ws?: string }) => ask({ op: 'overlay', action: 'workbench', ...(opts.ws ? { ws: opts.ws } : {}) }));
  elementCmd.command('close <target>').description('Close an element (kind or ov id), whatever its frame')
    .action((target: string) => ask({ op: 'overlay', action: 'close', ...(/^ov\d+$/.test(target) ? { id: target } : { kind: target }) }));
  elementCmd.command('host <kind> [key]').description('(internal) draw an element in the tab frame full-pane — the server runs this in a host tab')
    .action(async (kind: string, key: string | undefined) => {
      const { createElementHost, ENTER_HOST, LEAVE_HOST } = await import('../els/element-host.js');
      const socket = elsSocketPath();
      let acts: Promise<unknown> = Promise.resolve();
      const style = configPopupStyleSource();                     // ELS-POPUP-STYLE: the tab host is dressed like the popup
      const host = createElementHost({ kind, key: key ?? 'default', style: style.get, write: (text) => { process.stdout.write(text); },
        size: () => ({ cols: process.stdout.columns || 80, rows: process.stdout.rows || 24 }),
        act: (act) => { acts = acts.then(() => requestEls(socket, { op: 'overlay', ...act })).catch(() => undefined); } });
      const decode = createKeyDecoder();
      process.stdout.write(ENTER_HOST);
      await new Promise<void>((resolve) => {
        const stop = (): void => { watch.close(); process.stdout.off('resize', onResize); resolve(); };
        const onResize = (): void => { process.stdout.write('\u001b[2J'); host.paint(); };
        const watch = watchOverlays(socket, (stack) => { if (host.stack(stack)) stop(); });
        process.stdout.on('resize', onResize);
        if (process.stdin.isTTY) { process.stdin.setRawMode(true); process.stdin.resume(); process.stdin.on('data', (chunk: Buffer) => host.key(decode(chunk))); }
      });
      await acts;
      try { process.stdin.setRawMode(false); } catch { /* not a TTY */ }
      process.stdout.write(LEAVE_HOST);
      process.exit(0);
    });
  // ELS-ZAXIS fallback: the read-only Obsidian viewer in this pane (vault = config obsidian.vault) — the widget «obsidian» runs it.
  side.command('obsidian').description('Read-only Obsidian viewer in this pane: note list + markdown (vault = config obsidian.vault) · j/k Enter ⌫ · n new note · q quit')
    .option('--file <md>', 'show one markdown file read-only instead of the vault (a sidechat answer taken out to a tab)')
    .action(async (opts: { file?: string }) => {
      const { createObsidianTab, ENTER_TAB, LEAVE_TAB } = await import('../els/obsidian-tab.js');
      const { getUserConfig } = await import('../user-config.js');
      const vault = (): string | undefined => { try { return getUserConfig().obsidian?.vault; } catch { return undefined; } };
      const { requestElnAttach, attachToast } = await import('../els/eln-attach.js');
      const attach = async (rel: string): Promise<string> => attachToast(await requestElnAttach((r) => requestEls(elsSocketPath(), r as ElsRequest), { path: rel, source: 'obsidian' })).text;
      const tab = createObsidianTab({ vault, attach, backupDir: () => join(dirname(elsJournalPath()), 'obsidian-backup'), ...(opts.file ? { file: opts.file } : {}), write: (text) => { process.stdout.write(text); }, size: () => ({ cols: process.stdout.columns || 80, rows: process.stdout.rows || 24 }) });
      const decode = createKeyDecoder();
      process.stdout.write(ENTER_TAB);
      tab.paint();
      if (!process.stdin.isTTY) { process.stdout.write(LEAVE_TAB); return; }
      process.stdin.setRawMode(true);
      process.stdin.resume();
      await new Promise<void>((resolve) => {
        const onResize = (): void => { process.stdout.write(`${'\u001b'}[2J`); tab.paint(); };
        process.stdout.on('resize', onResize);
        process.stdin.on('data', (chunk: Buffer) => { if (tab.key(decode(chunk))) { process.stdout.off('resize', onResize); resolve(); } });
      });
      try { process.stdin.setRawMode(false); } catch { /* not a TTY any more */ }
      process.stdout.write(LEAVE_TAB);
      process.exit(0);
    });
  // ELS-FILES: the read-only file browser in this pane (popup twin: ctrl+b f) — the widget «files» runs it.
  side.command('files [dir]').description('Read-only file browser in this pane: list + preview · j/k Enter ⌫ . / · Enter = $PAGER · q quit')
    .action(async (dir: string | undefined) => {
      const { createFilesTab, ENTER_FILES_TAB, LEAVE_FILES_TAB } = await import('../els/files-tab.js');
      const { resolve } = await import('node:path');
      const { spawnSync } = await import('node:child_process');
      const tab = createFilesTab({ dir: resolve(dir ?? process.cwd()), env: process.env, write: (text) => { process.stdout.write(text); },
        size: () => ({ cols: process.stdout.columns || 80, rows: process.stdout.rows || 24 }),
        run: (argv) => { try { process.stdin.setRawMode(false); } catch { /* not a TTY */ } spawnSync(argv[0]!, argv.slice(1), { stdio: 'inherit' }); try { process.stdin.setRawMode(true); } catch { /* not a TTY */ } } });
      const decode = createKeyDecoder();
      process.stdout.write(ENTER_FILES_TAB);
      tab.paint();
      if (!process.stdin.isTTY) { process.stdout.write(LEAVE_FILES_TAB); return; }
      process.stdin.setRawMode(true);
      process.stdin.resume();
      await new Promise<void>((done) => {
        const onResize = (): void => { process.stdout.write('\u001b[2J'); tab.paint(); };
        process.stdout.on('resize', onResize);
        process.stdin.on('data', (chunk: Buffer) => { if (tab.key(decode(chunk))) { process.stdout.off('resize', onResize); done(); } });
      });
      try { process.stdin.setRawMode(false); } catch { /* not a TTY any more */ }
      process.stdout.write(LEAVE_FILES_TAB);
      process.exit(0);
    });
  // BURST-BOARD-GENERAL: `els widget add <name> [--ws W]` — a read-only board as a tab «▦ <name>» (journaled: back after restart).
  const widget = side.command('widget').description('Read-only board widgets as tabs: add <name> [--ws W] · ls');
  widget.command('ls').description('List the board widgets (name · ready/unavailable · what it shows)')
    .action(async () => { const { widgetListing } = await import('../els/widget-registry.js'); emit({ exitCode: 0, message: widgetListing(process.env) }); });
  widget.command('add <name>').description('Open a board widget as a tab «▦ <name>» in this workspace (or --ws W)')
    .option('--ws <name>', 'workspace (default: the els workspace this shell runs in, else the folder name)')
    .action(async (name: string, opts: { ws?: string }) => {
      const { widgetLaunch, widgetWorkspace } = await import('../els/widget-registry.js');
      const w = widgetLaunch(name, process.env);
      if (!w.ok) { emit({ exitCode: 2, message: `els widget add: ${w.reason}` }); return; }
      return createPane({ ws: widgetWorkspace(opts.ws, process.env, process.cwd()), title: w.title }, [...w.command], false);
    });
  side.command('read <pane>')
    .description('Read a pane: a local pane id, ws/tab/pane, or host:ws/tab/pane on a registered host')
    .action(async (pane: string) => emit(await federation().read(pane)));
  registerPeekWatchCommands(side, peekDeps);
  side.command('status <pane>')
    .description('What a pane is doing, from the PTY the server owns: working/idle/exited/unknown (+ why) · input empty · last output ago · running tool')
    .option('--json', 'the PaneStatus object as JSON')
    .action(async (pane: string, opts: { json?: boolean }) => {
      // STUCK-HAND-DETECTION ③: host:ws/tab/pane reads a remote pane (the HQ said «unknown pane» for minim5 · msb1 before)
      const panes = federation();
      const answer = await panes.status(pane);
      if (answer.exitCode !== 0 || opts.json) { emit(answer); return; }
      const status = JSON.parse(answer.message) as PaneStatus;
      const screen = status.reason === UNRECOGNISED_PROMPT ? await panes.read(pane) : undefined;
      emit({ exitCode: 0, message: formatPaneStatus(status, screen?.exitCode === 0 ? screen.message : undefined) });
    });
  side.command('grep <pattern>')
    .description('Search the last screen of every pane — this host, the registered hosts and the herdr rows — for a literal pattern (hits as JSON: address · line · text)')
    .action(async (pattern: string) => emit(await grepEverywhere(pattern)));
  // ELS-DUMP (대표 12-01 16:0x): every pane's activity and screen, local and remote, in one time-named folder (read-only).
  const collect = (value: string, previous: string[] = []): string[] => [...previous, value];
  side.command('dump')
    .description('Dump every pane (this host + els/hosts.json hosts): activity table (index.md · index.json) and each screen as .ans (colours) · .svg · .txt, one screens.html per space, under ~/.elanous/els/dumps/<YYYYMMDD-HHMMSS>/')
    .option('--ws <space>', 'only this space (name or id · repeatable · remote spaces of the same name included)', collect)
    .option('--host <host>', 'only this host (repeatable)', collect)
    .option('--lines <n>', 'keep only the last n screen lines')
    .option('--json', 'the summary (hosts · counts · folder) as JSON')
    .action(async (opts: { ws?: string[]; host?: string[]; lines?: string; json?: boolean }) => {
      const lines = opts.lines === undefined ? undefined : Number.parseInt(opts.lines, 10);
      if (lines !== undefined && (!Number.isFinite(lines) || lines < 1)) { emit({ exitCode: 2, message: 'els dump: --lines needs a positive number' }); return; }
      const { runDump, dumpSummaryLine, readDumpPolicy } = await import('../els/dump.js');
      const fed = federation();
      const result = await runDump({
        list: () => fed.list(),
        frame: (address) => fed.frame(address),
        maintenanceHosts: await (async () => { try { const { seatStateRoot } = await import('../loop-agent/bodies/run-lifecycle-shared.js'); const { readMaintenanceHosts } = await import('../els/pane-stall.js'); return readMaintenanceHosts(join(seatStateRoot(), 'RES'), join(getElanousConfigDir(), 'config.json')); } catch { return new Set<string>(); } })(),
        now: () => Date.now(),
        mkdir: (path) => mkdirSync(path, { recursive: true }),
        write: (path, content) => writeFileSync(path, content),
        log: (event, data) => debug.log('els', event, data),
      }, { root: join(elanousStateRoot(), 'els', 'dumps'), loopRoot: join(liveStateRoot(), 'loop-dumps'), policy: readDumpPolicy(), ...(opts.ws?.length ? { spaces: opts.ws } : {}), ...(opts.host?.length ? { hosts: opts.host } : {}), ...(lines !== undefined ? { lines } : {}) });
      try { debug.flush(); } catch { /* the log line is best-effort */ }
      if ('error' in result) { emit({ exitCode: 1, message: `els dump: ${result.error}` }); return; }
      emit({ exitCode: 0, message: opts.json ? JSON.stringify({ dir: result.dir, at: result.at, summary: result.summary, hosts: result.hosts }, null, 2) : dumpSummaryLine(result) });
    });
  side.command('send <pane> <text>')
    .description('Type text into a live pane and press Enter (--no-enter: text only)')
    .option('--no-enter', 'do not press Enter after the text')
    // #38988 (main, newer than #90792 13:54) — the person CLI send presses Enter through the verified paste
    // path (raw text intact as a bracketed paste, turn start observed). The machine paths keep the #38608
    // must ② split: cleaned `send` types text only, raw `input` (attach, `els pane run`/`send-keys`) presses keys.
    .action(async (pane: string, text: string, opts: { enter: boolean }) => emit(await routeElsSend(pane, text, opts.enter, {
      localHost: elsHostName(),
      from: process.env.ELANOUS_TRACK || process.env.ELANOUS_SEAT || 'unknown',
      remoteDo: (target, line, from) => federation().do(target, line, from),
      local: (request) => requestEls(elsSocketPath(), request),
    })));
  side.command('do <pane> <text>')
    .description('Type a line into a pane (local, ws/tab/pane or host:ws/tab/pane): marked «⇢ from · text», queued while the pane\'s turn is running. A local pane walks the control door first (default deny).')
    .option('--from <seat>', 'who is sending (shown to the receiver)', process.env.ELANOUS_TRACK || process.env.ELANOUS_SEAT || 'unknown')
    .action(async (pane: string, text: string, opts: { from: string }) => emit(await controlledDo({
      stateDir: elsControlDir(),
      from: opts.from,
      uid: process.getuid?.() ?? -1,
      ...localControl(),
      send: (target, line, from) => federation().do(target, line, from),
      ask: askHitlOnTerminal(HITL_TIMEOUT_MS),
    }, pane, text)));

  // Classic PTY capture on the thin els connection: the owner reuses src/capture + src/tool-runtime/pty-recording-runtimes.
  side.command('snapshot <pane>')
    .description('Save a pane\'s screen as an svg artifact (classic capture engine): prints {path}')
    .action((pane: string) => { adoptOwnerCredential(); return ask({ op: 'snapshot', pane }); });
  side.command('record <pane>')
    .description('Record a pane\'s PTY output: first call starts (prints {recordingId}), the next call for the pane (even after it was closed) stops and saves the asciicast: prints {path}')
    .action((pane: string) => { adoptOwnerCredential(); return ask({ op: 'record', pane }); });
  side.command('input <pane> <text>')
    .description('Submit a direct operator line through the owner control door')
    .option('--from <seat>', 'display name only', process.env.ELANOUS_TRACK || process.env.ELANOUS_SEAT || 'unknown')
    .action(async (pane: string, text: string, opts: { from: string }) => emit(await routeElsInput(pane, text, opts.from, {
      localHost: elsHostName(),
      remoteDo: (target, line, from) => federation().do(target, line, from),
      local: (request) => requestEls(elsSocketPath(), request),
    })));

  // herdr's words: `els workspace|tab|pane …` (JSON `{result:{…}}` with *_id fields). The commands above stay as aliases.
  const listJson = async (): Promise<{ failed?: ElsResult; listed?: Parameters<typeof herdrPanes>[0] }> => {
    const answer = await federation().list();
    return answer.exitCode === 0 ? { listed: JSON.parse(answer.message) } : { failed: answer };
  };
  const printJson = (value: object): void => emit({ exitCode: 0, message: JSON.stringify(value, null, 2) });
  const workspace = side.command('workspace').alias('ws').description('Workspaces: list · create · rename · close · move · coordinator');
  registerCoordinatorCommands(workspace, async (request) => {
    adoptOwnerCredential();
    await ask(request);
  });
  workspace.command('list').description('Workspaces as JSON').action(async () => {
    const { failed, listed } = await listJson(); if (failed) emit(failed); else printJson(herdrWorkspaces(listed!));
  });
  workspace.command('create')
    .description('Open a workspace with one shell pane (defaults: cwd = here, label = folder name)')
    .option('--cwd <folder>', 'working directory').option('--label <name>', 'workspace name')
    .argument('[command...]', 'command after -- (default: $SHELL)')
    .action((command: string[] = [], opts: { cwd?: string; label?: string }) => createPane({ ...(opts.cwd ? { cwd: opts.cwd } : {}), ...(opts.label ? { ws: opts.label } : {}) }, command, true));
  workspace.command('rename <workspace> <name>').description('Rename a workspace')
    .action((id: string, name: string) => ask({ op: 'rename', kind: 'workspace', id, name }));
  workspace.command('close <workspace>').description('Close a workspace: stop its panes and forget it')
    .action((ws: string) => ask({ op: 'close-workspace', ws }))
    .hook('postAction', () => { void syncSeatRegistry(); });
  workspace.command('move <workspace>').description('Put a workspace before another one (default: last) — the order every els screen and the eln side tab show')
    .option('--before <workspace>', 'the workspace it goes in front of')
    .action((ws: string, opts: { before?: string }) => ask({ op: 'reorder', kind: 'workspace', id: ws, ...(opts.before ? { before: opts.before } : {}) }));
  side.command('rename <kind> <id> <name>').description('Rename a tab by id or unique name')
    .action((kind: string, id: string, name: string) => ask({ op: 'rename', kind, id, name }));
  const tab = side.command('tab').description('Tabs (herdr words): list · close · move');
  tab.command('list').option('--workspace <id>', 'only this workspace').description('Tabs as JSON').action(async (opts: { workspace?: string }) => {
    const { failed, listed } = await listJson(); if (failed) emit(failed); else printJson(herdrTabs(listed!, opts.workspace));
  });
  tab.command('close <tab>').description('Close a tab and all its panes (a person at a terminal confirms; the OP coordinator closes seat tabs without asking)')
    .hook('postAction', () => { void syncSeatRegistry(); })
    .option('-y, --yes', 'close without the prompt: the caller has already decided (a script, a duplicate OP tab)')
    .action(async (id: string, opts: { yes?: boolean }) => {
      // DEMO-PANE-EXIT-VISIBLE (demo audit 11-25): a duplicate OP tab blocked `els seat OP` and the close needed a terminal.
      if (opts.yes) { await ask({ op: 'close-tab', tab: id, confirmed: true }); return; }
      // ELS-OP-CLOSE-TAB (대표 11-24): without a terminal (an OP seat's tool, a script) nobody can answer a prompt — send the
      // close unconfirmed and let the server decide: the OP coordinator / same-UID operator may close a seat tab, a
      // hand seat still needs a person, and the OP tab itself is always refused without one.
      // ELS-HERDR-CLI-PARITY ② (tab-close bisect 11-24): the server refuses an unconfirmed close of a
      // tab no seat owns — report it exactly like the interactive path reports a timed-out prompt —
      // exit 2, the same words — while the OP seat-tab close above still lands unconfirmed.
      if (!process.stdin.isTTY || !process.stdout.isTTY) {
        const result = await requestEls(elsSocketPath(), cliRequest({ op: 'close-tab', tab: id }));
        emit(result.exitCode !== 0 && /close-tab denied/.test(result.message)
          ? { exitCode: 2, message: `els tab close: confirmation unavailable (${result.message})` }
          : result);
        return;
      }
      const decision = await askHitlOnTerminal(HITL_TIMEOUT_MS)(`Close tab ${id} and all its panes? [y/N] `);
      if (decision !== 'approve') emit({ exitCode: 2, message: `els tab close: ${decision === 'timeout' ? 'confirmation unavailable' : 'cancelled'}` });
      await ask({ op: 'close-tab', tab: id, confirmed: true });
    });
  tab.command('move <tab>').description('Move a tab to a workspace, or reorder it within its workspace')
    .option('--before <tab>', 'the tab it goes in front of')
    .option('--workspace <workspace>', 'destination workspace (id or name)')
    .action((id: string, opts: { before?: string; workspace?: string }) => {
      if (opts.before && opts.workspace) return emit({ exitCode: 2, message: 'els tab move: --before and --workspace cannot be combined' });
      return opts.workspace ? ask({ op: 'move-tab', tab: id, ws: opts.workspace }) : ask({ op: 'reorder', kind: 'tab', id, ...(opts.before ? { before: opts.before } : {}) });
    });
  // ELS-TILE-MODE: `els tile` / `els attach --tile --ws <ws>` — the panes of one workspace as a live grid (ctrl+b t toggles).
  const runTile = async (opts: { ws?: string; grid?: string; stage?: boolean; feed?: string; all?: boolean; spaces?: boolean; active?: boolean; remote?: boolean; autoPage?: string }): Promise<void> => {
    const grid = parseTileGrid(opts.grid);
    if (!grid) { emit({ exitCode: 2, message: `els tile: --grid must be one of ${TILE_GRIDS.join(' | ')}` }); return; }
    if (!process.stdin.isTTY || !process.stdout.isTTY) { emit({ exitCode: 2, message: 'els tile: needs a terminal (use `els pane read` from scripts)' }); return; }
    if (insideElsPane(process.env, elsSocketPath())) { emit({ exitCode: 1, message: NESTED_ELS_MESSAGE }); return; }
    const ready = await ensureServer(supervisorDeps());
    if (!ready.ok) { emit({ exitCode: 1, message: ready.message }); return; }
    adoptOwnerCredential();
    const feed = opts.feed;
    const stage = opts.stage || feed ? { stage: { ...(feed ? { readFeed: (): string | undefined => { try { const text = readFileSync(feed, 'utf8'); return text.slice(-16_384); } catch { return undefined; } } } : {}) } } : {};
    const autoPageMs = opts.autoPage !== undefined ? Math.round(Number(opts.autoPage) * 1000) : undefined;
    if (autoPageMs !== undefined && !(autoPageMs >= 1000)) { emit({ exitCode: 2, message: 'els tile: --auto-page needs seconds ≥ 1' }); return; }
    process.exitCode = await runAppView(undefined, undefined, { ...(opts.ws ? { ws: opts.ws } : {}), grid, ...stage,
      ...(opts.all ? { all: true } : {}), ...(opts.spaces ? { spaces: true } : {}), ...(opts.active ? { active: true } : {}),
      ...(opts.remote === false ? { remote: false } : {}), ...(autoPageMs ? { autoPageMs } : {}) });
  };
  side.command('tile')
    .description('Show every pane of a workspace at once as a live grid (arrows/hjkl focus · Enter zoom · ctrl+b t back · ctrl+b q quit)')
    .option('--ws <workspace>', 'the workspace to tile (default: the current one)')
    .option('--grid <grid>', 'auto | 2x2 | 3x3 | 4x3', 'auto')
    .option('--stage', 'staged demo layout: conductor ribbon, new-tile highlight, pulsing active tiles, spotlight/verdict/receipt from --feed')
    .option('--feed <file>', 'with --stage: JSON-lines feed the conductor appends ({phase,nodes,spotlightPane,spotlightMs,verdictPane,receipt,spotlightCaption,counters})')
    .option('--all', 'every pane of every space in one grid (space band + label · space→tab order · paged)')
    .option('--spaces', 'one tile per space (coordinator · hands · status dots · live line) · Enter opens · Esc goes up')
    .option('--active', 'only working panes')
    .option('--no-remote', 'leave out 🌐 remote panes')
    .option('--auto-page <sec>', 'advance pages every <sec> seconds (demo)')
    .action((opts: { ws?: string; grid?: string; stage?: boolean; feed?: string; all?: boolean; spaces?: boolean; active?: boolean; remote?: boolean; autoPage?: string }) => runTile(opts));
  side.command('attach [pane]')
    .description('Show a local pane or registered host:ws/tab/pane live (ctrl+b q detaches) · --tile shows a workspace as a live grid')
    .option('--tile', 'open in tile mode (every pane of --ws as a live grid)')
    .option('--ws <workspace>', 'with --tile: the workspace to tile')
    .option('--grid <grid>', 'with --tile: auto | 2x2 | 3x3 | 4x3', 'auto')
    .option('--stage', 'with --tile: staged demo layout (see els tile --help)')
    .option('--feed <file>', 'with --stage: the conductor feed (JSON lines)')
    .option('--all', 'every pane of every space in one grid (space band + label · space→tab order · paged)')
    .option('--spaces', 'one tile per space (coordinator · hands · status dots · live line) · Enter opens · Esc goes up')
    .option('--active', 'only working panes')
    .option('--no-remote', 'leave out 🌐 remote panes')
    .option('--auto-page <sec>', 'advance pages every <sec> seconds (demo)')
    .action(async (ref: string | undefined, opts: { tile?: boolean; ws?: string; grid?: string; stage?: boolean; feed?: string; all?: boolean; spaces?: boolean; active?: boolean; remote?: boolean; autoPage?: string }) => {
      if (opts.tile || opts.all || opts.spaces) { await runTile(opts); return; }
      if (!ref) { process.stderr.write('els attach: needs a pane (or --tile --ws <workspace>)\n'); process.exitCode = 2; return; }
      // The route seam first: a host on a route kind this build has no transport for (relay · vm) gets no request at all.
      const windowTarget = federation().attachTarget(ref);
      if (windowTarget && 'refused' in windowTarget) { process.stderr.write(`${windowTarget.refused}\n`); process.exitCode = 2; return; }
      if (!process.stdin.isTTY || !process.stdout.isTTY) {
        process.stderr.write('els attach: needs a terminal (use `els pane read` / `els pane send-text` from scripts)\n');
        process.exitCode = 2;
        return;
      }
      let remote: FederatedHost | undefined;
      // Stage 5: a registered host without a pinned SSH attach (or a `host/pane` ref) attaches over its tailnet window.
      if (windowTarget && !windowTarget.host.attach) {
        process.exitCode = await runAttachView(ref, undefined, windowTarget);
        return;
      }
      if (ref.includes(':') && !parseAddress(ref)?.host) {
        process.stderr.write('els attach: invalid remote address\n'); process.exitCode = 2; return;
      }
      if (parseAddress(ref)?.host) {
        try { remote = resolveSshAttach(loadHostRegistry(elsHostsPath(elanousStateRoot())), ref).host; }
        catch (error) { process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`); process.exitCode = 2; return; }
      } else adoptOwnerCredential();
      const code = await runAttachView(ref, remote);
      process.exitCode = code;
    });
  side.command('attach-stdio <pane> <cols> <rows> [base-url] [ws] [tab]')
    .description('SSH bridge (ELS-SSH-ATTACH-ANYWHERE): carry the attach wire on stdio, so a pane of this host can be attached from anywhere')
    .action(async (ref: string, cols: string, rows: string, baseUrl?: string, ws?: string, tab?: string) => {
      if (baseUrl && ws && tab) {
        clearInheritedElsCredentials();
        process.exitCode = await runSshReadBridge(ref, Number(cols) || 80, Number(rows) || 24, baseUrl, ws, tab);
      }
      else process.exitCode = await runAttachStdioBridge(ref, cols, rows);
    });
  // ELN-INPUT-API §3 (대표 12-02 17:0x «멀티 파일 참조나 paste 등등»): `eln input …` hands files or text to an eln tab's input line
  // through its input API (chips · queued while the person types · never Enter). In a side shell the target is the shell's
  // own eln tab: `make test 2>&1 | eln input paste --as file`.
  const inputAsk = async (request: Record<string, unknown>): Promise<void> => emit(await requestEls(process.env.ELANOUS_ELS_SOCKET?.trim() || elsSocketPath(), request as ElsRequest, 15_000));
  const to = (opts: { to?: string }): Record<string, string> => opts.to ? { pane: opts.to } : {};
  const input = program.command('input').description("Hand files or text to an eln tab's input line (never Enter): attach · paste · draft · state");
  input.command('attach <paths...>').description('Attach files, folders or images (several at once)')
    .option('--to <pane>', "the eln tab (default: this side shell's own eln tab)")
    .action((paths: string[], opts: { to?: string }) => inputAsk({ op: 'eln-input', action: 'attach', paths: paths.map((one) => resolvePath(one)), source: 'cli', ...to(opts) }));
  input.command('paste [text]').description('Paste text (or stdin); a big paste becomes an attached file')
    .option('--as <kind>', 'file = always attach it as a file')
    .option('--to <pane>', "the eln tab (default: this side shell's own eln tab)")
    .action(async (text: string | undefined, opts: { as?: string; to?: string }) => {
      const body = text ?? (process.stdin.isTTY ? '' : await Bun.stdin.text());
      await inputAsk({ op: 'eln-input', action: 'paste', text: body, ...(opts.as === 'file' ? { asFile: true } : {}), source: 'cli', ...to(opts) });
    });
  input.command('draft <action> [text]').description('The input line: get · set <text> · append <text>')
    .option('--to <pane>', "the eln tab (default: this side shell's own eln tab)")
    .action((action: string, text: string | undefined, opts: { to?: string }) => inputAsk({ op: 'eln-input', action: 'draft', draft: action, ...(text !== undefined ? { text } : {}), source: 'cli', ...to(opts) }));
  input.command('state').description('Is the person typing · a turn running · an approval open · queued items')
    .option('--to <pane>', "the eln tab (default: this side shell's own eln tab)")
    .action((opts: { to?: string }) => inputAsk({ op: 'eln-input', action: 'state', source: 'cli', ...to(opts) }));
  const pane = side.command('pane').description('Panes (herdr words): list · read · send-text · send-keys · run · close');
  pane.command('list').option('--workspace <id>', 'only this workspace').description('Panes (all registered hosts) as JSON')
    .action(async (opts: { workspace?: string }) => {
      const { failed, listed } = await listJson(); if (failed) emit(failed); else printJson(herdrPanes(listed!, opts.workspace));
    });
  pane.command('read <pane>').description('The pane\'s screen as text').action(async (ref: string) => emit(await federation().read(ref)));
  pane.command('send-text <pane> <text>').description('Type text, no Enter').action((ref: string, text: string) => ask({ op: 'send', pane: ref, text }));
  pane.command('run <pane> <text>').description('Type text and press Enter').action((ref: string, text: string) => ask({ op: 'input', pane: ref, bytes: `${text}\r` })); // #38608 must ② — raw path: Enter must reach the pane
  pane.command('send-keys <pane> <keys...>').description('Press keys: enter tab space backspace delete up down left right home end pageup pagedown shift+tab … (esc, ctrl+<key>, alt+<key> are refused)')
    .action((ref: string, keys: string[]) => {
      const bytes = keysToBytes(keys);
      if ('unknown' in bytes) { emit({ exitCode: 2, message: `els pane send-keys: unknown key ${bytes.unknown} (nothing was sent)` }); return; }
      return ask({ op: 'input', pane: ref, bytes: bytes.bytes }); // #38608 must ② — keys are raw control bytes
    });
  // Stage 5: a ref that names a remote host (`host:ws/tab/pane` or `host/pane`) is closed by the owner that has it.
  pane.command('close <pane>').description('Stop the pane and remove it')
    .action(async (ref: string) => { emit(await federation().close(ref, process.env.ELANOUS_TRACK || process.env.ELANOUS_SEAT || 'unknown')); })
    .hook('postAction', () => { void syncSeatRegistry(); });
  // ELS-HERDR-IMPORT: herdr is read once; the plan is shown and a person says yes; els panes come from the owner's `new`.
  side.command('import').description('Bring another layout into els').command('herdr')
    .description('Read this machine\'s herdr workspaces/tabs/panes (cwd), show the plan, ask, then open the missing ones in els (same workspace · tab label · cwd; existing ones skipped; herdr is not changed). Prints a receipt: created · skipped · failed')
    .action(async () => emit(await importHerdr({
      run: defaultHerdrCliRunner(process.env),
      request: (request) => requestEls(elsSocketPath(), request),
      confirm: askHitlOnTerminal(HITL_TIMEOUT_MS),
      shell: process.env.SHELL?.trim() || '/bin/sh',
      lockDir: join(elsControlDir(), 'import-herdr.lock'),
    })));

}

/** The person's terminal types with the server's owner token (read from the 0600 file next to the socket, like `els seat set`); a pane process keeps its pane token. */
function adoptOwnerCredential(): void {
  const token = humanOwnerToken({ env: process.env, socketPath: elsSocketPath(), isTerminal: Boolean(process.stdin.isTTY && process.stdout.isTTY) });
  if (token) process.env.ELANOUS_ELS_OWNER_TOKEN = token;
}

function clearInheritedElsCredentials(): void {
  delete process.env[AUTH_OWNER_TOKEN_ENV];
  delete process.env[AUTH_PANE_TOKEN_ENV];
}

/** The remote side of `els side attach-stdio` (ELS-SSH-ATTACH-ANYWHERE): ssh runs this on the
 *  remote host. stdin carries the attach wire (attach/input{bytes}/resize in, frame/end/error back
 *  out on stdout as JSON lines). The socket attach carries its own auth; an `auth` line off the wire is
 *  ignored (no credential is ever taken from the ssh stream). The pane and the size come from the ssh argv. */
function runAttachStdioBridge(pane: string, colsArg: string, rowsArg: string): Promise<number> {
  // A pipe is view-only even if the remote process inherited a real ELS credential from its launcher.
  if (!process.stdin.isTTY || !process.stdout.isTTY) clearInheritedElsCredentials();
  else adoptOwnerCredential(); // only the person's terminal may acquire the remote owner credential
  return new Promise((resolve) => {
    const cols = Number.parseInt(colsArg, 10) || 80;
    const rows = Number.parseInt(rowsArg, 10) || 24;
    const out = (payload: unknown): void => { process.stdout.write(`${JSON.stringify(payload)}\n`); };
    let attached: ReturnType<typeof attachEls> | undefined;
    let finished = false;
    const finish = (code: number): void => {
      if (finished) return;
      finished = true;
      attached?.detach();
      resolve(code);
    };
    const lines = createLineDecoder((line) => {
      if (!line) return;
      let parsed: Record<string, unknown>;
      try { parsed = JSON.parse(line) as Record<string, unknown>; } catch { return; /* not our wire */ }
      const op = parsed.op;
      if (op === 'auth') return;                                        // never trusts a credential off the wire: the socket attach authenticates itself
      if (op === 'attach') {
        if (attached) return;                                           // one attach per bridge
        attached = attachEls(elsSocketPath(), pane, { cols, rows }, {
          onFrame: (frame) => out({ op: 'frame', ...frame }),
          onEnd: (code, reason) => { out({ op: 'end', code: code ?? 0, reason }); finish(code === 0 ? 0 : 1); },
          onError: (message) => out({ op: 'error', message }),
        });
        return;
      }
      if (op === 'input' && typeof parsed.bytes === 'string') { attached?.input(parsed.bytes); return; }
      if (op === 'resize') { attached?.resize(Number(parsed.cols) || cols, Number(parsed.rows) || rows); return; }
      if (op === 'end') { finish(0); return; }                          // the ssh side hung up
    });
    process.stdin.on('data', (chunk: Buffer) => lines.push(chunk));
    process.stdin.on('end', () => finish(0));
    process.stdin.resume();
  });
}

/** The terminal side of `els attach`: raw keys → `input`, frames → one repaint, window size → `resize`. Returns the exit code. */
function ownBuildLabel(): string {
  const build = cliBuildIdentity();
  return versionLabel(build, buildCommitTime(build)).label;
}

function runAttachView(ref: string, remote?: FederatedHost, windowTarget?: { host: FederatedHost; pane: string }): Promise<number> {
  const label = ownBuildLabel();
  return new Promise((resolve) => {
    const size = () => ({ cols: process.stdout.columns || 80, rows: process.stdout.rows || 24 });
    const prefix = createPrefixFilter();
    const decodeKeys = createKeyDecoder();
    const mouse = createPaneViewMouse();
    let wheelRoute: WheelRoute = 'host';   // ELS-WHEEL-HISTORY: the route the last frame carried (the pane's current modes)
    let last = '';
    let lastBody: string[] | undefined;
    let lastNote = '';
    let note = '';
    const paint = (screen: string): void => {
      last = screen;
      const { cols, rows } = size();
      const body = screen.replace(/^\[screen \d+x\d+ cursor=[^\]]*\]\n/, '').replace(/^\[screen \d+x\d+ scrolled-back=\d+\]\n/, '').replace(/\n+$/, '').split('\n');
      // ELS-ATTACH-FRAME-DIFF (OP #127484 ③): when only some rows changed since the paint before, write those rows
      // cursor-addressed (herdr render_ansi pattern) instead of serialising the whole screen again; anything else —
      // the first paint, a resize, a scroll-back, a note change — is one full repaint as before.
      if (lastBody !== undefined && lastBody.length === body.length && note === lastNote) {
        const step = changedRowsPaint(lastBody, body, cols);
        if (step.changed.length > 0 && step.changed.length < body.length) {
          lastBody = body;
          // Cursor-address each changed row, then put the status line where drawView puts it: the last terminal row,
          // addressed there explicitly — the last changed row may sit anywhere, the status never rides its cursor.
          const last = step.changed[step.changed.length - 1] + 1;
          process.stdout.write(`${step.paint}\u001b[${rows};1H\u001b[7m${fitCells(statusLine(ref, [note, label].filter(Boolean).join(' · ')), cols)}\u001b[0m\u001b[${last};1H`);
          return;
        }
      }
      lastBody = body;
      lastNote = note;
      process.stdout.write(drawView({ screen, cols, rows, status: statusLine(ref, [note, label].filter(Boolean).join(' · ')) }));
    };
    let finished = false;
    // ELS-MOUSE-RELEASE: the leave bytes go out once, also when the process dies under the view (SIGHUP/uncaught exception).
    const leaveGuard = guardLeave({ proc: realProcess, write: (text) => { process.stdout.write(text); }, bytes: LEAVE_PANE_VIEW });
    const finish = (code: number, message: string, keepLastScreen = false): void => {
      if (finished) return;
      finished = true;
      if (retry) clearTimeout(retry);
      process.stdin.off('data', onKey);
      process.stdout.off('resize', onResize);
      try { process.stdin.setRawMode(false); } catch { /* not a TTY any more */ }
      process.stdin.pause();
      leaveGuard.leave();
      // The alternate screen is gone now: when the pane exited, its last screen stays readable in the normal buffer.
      if (keepLastScreen && last) process.stdout.write(`${lastScreenText(last)}\n`);
      if (message) process.stderr.write(`${message}\n`);
      resolve(code);
    };
    // The pane has one row fewer than the terminal: the status line takes the last one.
    const paneSize = () => { const { cols, rows } = size(); return { cols, rows: Math.max(3, rows - 1) }; };
    // D1a(ELS-SERVER-RESTART-SURVIVE): a server that went away after the pane was on screen is waited out — the
    // screen stays, the note says so, and the view re-attaches until the server answers again (every attach starts with
    // the pane's current screen, so the pane comes back as it was).
    // ELS-CLIENT-RECONNECT-ON-SERVER-RESTART (P0 · 12-05): the retries follow graphs/policies/els-reconnect.yaml (backoff,
    // give-up window), keys typed meanwhile are held and sent to the same pane after the re-attach, and the scroll offset
    // the view had is put back.
    const reconnectPolicy = loadReconnectPolicy();
    const reconnectGate = createReconnectGate(reconnectPolicy);
    const inputHold = createInputHold(reconnectPolicy.inputHoldMaxBytes);
    let back = 0;                     // the last frame's scroll offset (lines above the live bottom)
    let restoreBack = 0;              // the offset to put back on the first frame of a re-attach
    let away = false;                 // the server went away: typing is held, not sent
    const awayNote = (): string => { const held = inputHold.size(); const dropped = inputHold.dropped(); return held > 0 ? `${RECONNECT_NOTE} · ${held} key${held === 1 ? '' : 's'} held${dropped > 0 ? ` (${dropped} B dropped)` : ''}` : RECONNECT_NOTE; };
    let everFramed = false;
    let attached: ReturnType<typeof attachEls> | ReturnType<typeof attachElsOverSsh> | ReturnType<typeof attachRemote> | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const open = (): void => {
      const handlers: AttachHandlers = {
        onFrame: (frame) => {
          everFramed = true; wheelRoute = frame.wheelRoute ?? (frame.wheelPassthrough ? 'mouse-sgr' : 'host'); note = noteAfterFrame(note);   // the first recovered frame ends the reconnect note
          if (away) {
            away = false; reconnectGate.back();
            if (restoreBack > 0 && frame.back === 0 && attached && 'scroll' in attached) attached.scroll(restoreBack);
            restoreBack = 0;
            const held = inputHold.drain();
            if (held) attached?.input(held);
          }
          back = frame.back;
          paint(frame.screen);
        },
        // A pane that exits under the view is not a detach: say so and exit 1 (detach is the only 0).
        onEnd: (exitCode, reason) => {
          if (finished) return;
          if (!remote && !windowTarget && everFramed && isServerAway(reason)) {
            if (!away) restoreBack = back;
            away = true;
            reconnectGate.away(reason);
            if (isRestartAnnounced(reason)) reconnectGate.restartAnnounced();
            if (reconnectGate.expired()) { finish(1, giveUpMessage(reconnectPolicy, reason), true); return; }
            note = awayNote(); paint(last);
            retry = setTimeout(open, reconnectGate.waitMs()); retry.unref?.(); return;
          }
          finish(1, reason === 'pane exited' ? 'els attach: the pane exited' : (exitCode === 0 ? `els attach: ${reason || 'the stream ended'}` : reason), reason === 'pane exited');
        },
        onError: (problem) => { note = problem; paint(last); },
        // ELS-DRAG-COPY: the pane program's own copy (OSC 52) reaches the person's clipboard.
        onClipboard: (text) => {
          try { copyText(text, process.env, (bytes) => { process.stdout.write(bytes); }); note = `Copied ${[...text].length} characters`; } catch { note = 'Copy failed'; }
          paint(last);
        },
      };
      if (windowTarget) {
        attached = attachRemote(windowTarget.host, windowTarget.pane, paneSize(), handlers, `${elsHostName()}/${process.env.ELANOUS_TRACK || process.env.ELANOUS_SEAT || 'unknown'}`);
      } else if (remote) {
        const address = parseAddress(ref)!;
        // ELS-ATTACH-FRAME-DIFF: `diff:true` rides `attachEls` only — the ssh half (attachElsOverSsh →
        // `side attach-stdio` argv) carries no such flag on its wire, so the remote keeps full frames by contract.
        attached = attachElsOverSsh(remote, address.pane, paneSize(), handlers, undefined, address);
      } else attached = attachEls(elsSocketPath(), ref, paneSize(), handlers, { diff: true });   // ELS-ATTACH-FRAME-DIFF: rows-only frames, assembled in the client
    };
    open();
    const onKey = (chunk: Buffer): void => {
      const routed = mouse.feed(decodeKeys(chunk), wheelRoute, size().rows);
      if (routed.scroll !== 0 && attached && 'scroll' in attached) attached.scroll(routed.scroll);   // an ssh-bridged pane has no els scrollback lane
      const keys = prefix.feed(routed.send);
      if (keys.send) { if (away) { inputHold.push(keys.send); note = awayNote(); paint(last); } else attached?.input(keys.send); }
      if (keys.ignored) { note = `ctrl+b ${keys.ignored} 는 아직 없음`; paint(last); }
      if (keys.detach) { attached?.detach(); finish(0, ''); }
    };
    const onResize = (): void => { const next = paneSize(); attached?.resize(next.cols, next.rows); };
    process.stdout.write(ENTER_PANE_VIEW);
    process.stdin.setRawMode(true);
    process.stdin.resume();
    process.stdin.on('data', onKey);
    process.stdout.on('resize', onResize);
  });
}

/** REMOTE-PANE-SIZE (대표 11-25 «use the current terminal size exactly»): this process's real terminal (TIOCGWINSZ via
 *  process.stdout; `tput` only when stdout is not a TTY) and the pane area the els viewer would give a pane in it —
 *  the same chrome as attach-app paneSize (side panel + separator, tab row + status line). undefined = no terminal. */
export function viewerTerminal(): { cols: number; rows: number } | undefined {
  if (process.stdout.isTTY && process.stdout.columns && process.stdout.rows) return { cols: process.stdout.columns, rows: process.stdout.rows };
  try {
    const ask = (what: string): number => Number(spawnSync('tput', [what], { stdio: ['inherit', 'pipe', 'ignore'], encoding: 'utf8', timeout: 1_000 }).stdout.trim());
    const cols = ask('cols'); const rows = ask('lines');
    return process.stdin.isTTY && Number.isInteger(cols) && Number.isInteger(rows) && cols > 0 && rows > 0 ? { cols, rows } : undefined;
  } catch { return undefined; }
}
/** ELS-ELEMENT-HOST size rule input: this caller's terminal. Inside an els pane stdout is the pane area, so the side list
 *  and separator are added back (the terminal width whose pane area is this width). */
export function callerView(): { cols: number; rows: number } | undefined {
  const own = viewerTerminal();
  if (!own || !process.env.ELANOUS_ELS_PANE) return own;
  for (let cols = own.cols; cols <= own.cols + 80; cols++) {
    const left = sidebarWidthFor(cols, true);
    if (cols - (left ? left + 1 : 0) >= own.cols) return { cols, rows: own.rows + 2 };
  }
  return own;
}
export function viewerPaneArea(terminal: { cols: number; rows: number }, sidebarOpen = true): { cols: number; rows: number } {
  const left = sidebarWidthFor(terminal.cols, sidebarOpen);
  return { cols: Math.max(10, terminal.cols - (left ? left + 1 : 0)), rows: Math.max(3, terminal.rows - 2) };
}

/** GOAL-ORCHESTRATION-NL: the newest running goal orchestration (`eln orchestrate run` inside els) — its workspace and
 *  stage feed, so the bare els window can switch to its staged tile view. One small readdir per poll; no run → undefined. */
export function orchestrationStageWatch(workspaces: readonly string[]): { key: string; ws: string; readFeed: () => string | undefined } | undefined {
  const { elanousStateRoot } = require('../autopilot/state-paths.js') as typeof import('../autopilot/state-paths.js');
  const root = join(elanousStateRoot(), 'orchestrations');
  let names: string[];
  try { names = readdirSync(root).filter((n) => n.startsWith('orch-')).sort(); } catch { return undefined; }
  // Newest active els run IN ONE OF THIS WINDOW'S WORKSPACES first; a newer finished, headless or foreign-workspace run
  // never hides it. Run folders are small; finished ones are skipped by one stat each.
  const mine = new Set(workspaces);
  for (const id of [...names].reverse()) {
    if (existsSync(join(root, id, 'report.json'))) continue;
    try {
      const run = JSON.parse(readFileSync(join(root, id, 'run.json'), 'utf8')) as { backend?: string; workspace?: string };
      if (run.backend !== 'els' || !run.workspace || !mine.has(run.workspace)) continue;
      const feed = join(root, id, 'feed.jsonl');
      return { key: id, ws: run.workspace, readFeed: () => { try { return readFileSync(feed, 'utf8').slice(-16_384); } catch { return undefined; } } };
    } catch { /* half-written run.json: next */ }
  }
  return undefined;
}

/** The terminal side of bare `els`: raw keys → the app, window size → the app, the app's drawing → stdout. */
/** REMOTE-HAND-HND-POOL — the live `seatDisplay` dep of the els screen: seat-roles.yaml read once; any failure = none (plain ids). */
function liveSeatDisplay(): Pick<AttachAppDeps, 'seatDisplay'> {
  try {
    const { liveSeatRoles } = require('../kit/seat-area/index.js') as typeof import('../kit/seat-area/index.js');
    const { seatDisplayName, isPoolHand } = require('../kit/seat-area/display.js') as typeof import('../kit/seat-area/display.js');
    const { policy, source } = liveSeatRoles();
    if (source !== 'yaml') return {};
    const home = policy.hands?.homeWorkspace;
    // HND-ONE-SPACE: every pool hand (HAND-07 · HAND-CC-1 · HAND-AGY-4) is homed in HND, not only the HAND-<nn> names.
    return { seatDisplay: { name: (seat, host) => seatDisplayName(seat, host, policy), ...(home ? { hands: { isHand: (seat: string) => isPoolHand(seat, policy), home } } : {}) } };
  } catch { return {}; }
}

const RELAUNCH_VIEW_ENV = 'ELANOUS_ELS_RELAUNCH_VIEW';

function takeRelaunchView(): RelaunchView | undefined {
  const value = process.env[RELAUNCH_VIEW_ENV];
  delete process.env[RELAUNCH_VIEW_ENV];
  if (!value) return undefined;
  try { return JSON.parse(value) as RelaunchView; } catch { return undefined; }
}

async function runAppView(sidebar: boolean | undefined, initialPane?: string, tile?: AttachAppDeps['tile'], resume = takeRelaunchView()): Promise<number> {
  await (await import('../domains/standalone-log-sink.js')).registerStandaloneLogSink('els');
  const policy = loadElsLifecyclePolicy();
  const build = cliBuildIdentity();
  const builtAt = buildCommitTime(build);
  const command = elanousCommandFor({ prefixEnv: process.env.ELANOUS_INSTALL_PREFIX || process.env.ELANOUS_HOME, home: homedir(), exists: existsSync, execPath: process.execPath, entry: process.argv[1] });
  const [executable, ...entryArgs] = command;
  const prepare = (sha: string): Promise<boolean> => new Promise(resolve => {
    if (!executable || pictures?.busy()) { resolve(false); return; }   // a picture on its way is no idle view
    execFile(executable, [...entryArgs, '--version'], { timeout: policy.timeoutMs }, (error, stdout) =>
      resolve(!error && stdout.trim().split(/\s+/u).at(-1) === sha));
  });
  const decodeKeys = createKeyDecoder();
  // One identity per attach session; watch reconnects retain it, separate clients never share it.
  const overlayViewerId = crypto.randomUUID();
  const hosts = federation();                                    // the other hosts' panes (registered els hosts + herdr), read-only
  let overlayActs: Promise<void> = Promise.resolve();            // ELS-ZAXIS: overlay acts, serialized
  const popupStyle = configPopupStyleSource();                   // ELS-POPUP-STYLE: config els.popupStyle, live (next poll repaint)
  let workerRegistryReader: WorkerRegistryStore | undefined;
  const subagentUx = (): SubagentUxProjection | undefined => {
    const dbPath = join(nexusRootDir(), 'worker-registry.sqlite');
    if (!existsSync(dbPath)) return undefined;
    try {
      workerRegistryReader ??= new WorkerRegistryStore(dbPath);
      return readSubagentUxFromStore(workerRegistryReader);
    } catch { return undefined; }
  };
  // ELS-SLOW-LINE-LATEST-FRAME: one write at a time, confirmed by the terminal itself — nothing piles up in ssh.
  const line = openSlowLine((event, data) => debug.log('els', event, data));
  // TERMINAL-PICTURE-ROAD: only for a person on another computer. Here a pasted picture is already a file of this computer.
  const pictures: PictureReceiver | undefined = process.env.SSH_CONNECTION ? createPictureReceiver({
    computer: hostname(),
    write: (text) => { process.stdout.write(text + pictures!.offer); },
    save: async (blob, filename) => {
      const saved = await saveAttachmentBlob({ blob, filename, from: 'terminal' });
      if (!saved.ok) throw new Error(`${saved.reason} ${saved.detail ?? ''}`);
      return saved.entry.path;
    },
    target: () => app.pasteTarget(),
    paste: (target, path) => app.pastePath(target, path),
    log: (event, data) => debug.log('els', event, data),
  }) : undefined;
  const app = attachApp().createAttachApp({
    // SIDETAB-LOOP-AGENTS-UNDER-SPACE: the side list's heartbeat rows read the trigger registry (cached ≥10 s, read-only).
    loopFacts: createLoopFactsSource(`${effectiveInstanceRoot()}/graph-trigger-registry.db`),
    subagentUx,
    // ELS-VOICE-CONTROL-POPUP: ctrl+b : asks the cheap one-shot model (budget tier; local LM Studio fallback) — null = rules.
    voiceModel: async (prompt) => (await import('../domains/signal-dedup.js')).llmOnce(prompt),
    remote: { list: () => hosts.list(), read: (address) => hosts.read(address),
      tolerance: { pollEveryTicks: loadRemoteLsPolicy().pollEveryTicks, downAfterFailures: loadRemoteLsPolicy().downAfterFailures },
      resize: (address, cols, rows) => hosts.resize(address, cols, rows, process.env.ELANOUS_TRACK || process.env.ELANOUS_SEAT || 'unknown') },
    // REMOTE-HAND-HND-POOL: seat-roles.yaml `display` names ⊕ the hands' home (read once · unreadable = plain ids).
    ...liveSeatDisplay(),
    request: (request) => requestEls(elsSocketPath(), request.op === 'overlay' ? { ...request, viewerId: overlayViewerId } : cliRequest(request)),
    attach: (pane, size, handlers) => attachEls(elsSocketPath(), pane, size, handlers),
    // ELS-ZAXIS: the server's overlay stack by push; clicks/Esc/keys go back as overlay acts; elements render here.
    overlays: {
      viewerId: overlayViewerId,
      watch: (onStack, onSide) => watchOverlays(elsSocketPath(), onStack, overlayViewerId, onSide),
      // Acts go out ONE at a time, in key order: separate connections could land out of order («jjj» ending on row 2).
      act: (act) => {
        const sent = overlayActs.then(() => requestEls(elsSocketPath(), { op: 'overlay', action: act.action, viewerId: overlayViewerId, id: act.id, ...(act.props !== undefined ? { props: act.props } : {}), ...(act.frame ? { frame: act.frame } : {}),
          ...(act.dx !== undefined ? { dx: act.dx } : {}), ...(act.dy !== undefined ? { dy: act.dy } : {}), ...(act.view ? { view: act.view } : {}) }));
        overlayActs = sent.then(() => undefined, () => undefined);
        return sent.catch(() => undefined);                       // ELS-ELEMENT-HOST-FU ①: the frame answer names the new tab
      },
      renderers: elements().elementRenderers(popupStyle.get),
      keys: elements().elementKeys(),
      paintKey: popupStyle.get,
    },
    // ELS-FIRST-RUN-FU3 ② · ELS-APP-RENDER-SINGLE-FRAME: an unchanged screen writes nothing; otherwise only the changed
    // rows, as one write inside a DEC 2026 synchronized update.
    write: createAppFrameWriter((text) => { process.stdout.write(pictures ? text + pictures.offer : text); }, line),
    size: () => ({ cols: process.stdout.columns || 80, rows: process.stdout.rows || 24 }),
    cwd: process.cwd(),
    buildLabel: ownBuildLabel(),
    ownBuild: { sha: build.sha, ...(builtAt !== undefined ? { builtAt } : {}) },
    relaunch: { idleMs: policy.clientIdleMs, resume, prepare },
    env: process.env,
    setInterval: (callback, ms) => { const handle = setInterval(callback, ms); handle.unref?.(); return handle; },
    clearInterval: (handle) => clearInterval(handle as ReturnType<typeof setInterval>),
    // 출처: 내부 문서 `ELS-SIDETAB-SERVER` «맨 els 전체 화면» — the left list follows the server once a second, like the TUI sidetab.
    pollMs: 1_000,
    chatCommand: elanousCommandFor({ prefixEnv: process.env.ELANOUS_INSTALL_PREFIX, home: homedir(), exists: existsSync, execPath: process.execPath, entry: process.argv[1] }),
    memory: viewMemory(),
    // ELS-LAYOUT-MODES: split menu actions and side-tab open / close, with the input that drove them (elanous logs · els).
    log: (event, data) => debug.log('els', event, data),
    // ELS-RIGHT-SIDETAB: the right slot's first view (config els.rightView) and a remote tab's file reads (right-views/live.ts).
    ...attachApp().liveRightPanelDeps(),
    ...(sidebar === undefined ? {} : { sidebar }),
    ...(tile ? { tile } : { stageWatch: orchestrationStageWatch }),
  });
  const onKey = (chunk: Buffer): void => {
    const decoded = decodeKeys(chunk);
    const text = pictures ? pictures.keys(decoded) : decoded;
    if (!text) return;
    const typed = line ? line.keys(text, (late) => app.key(late)) : text;
    if (typed) app.key(typed);
  };
  const onResize = (): void => app.resized();
  // ELS-MOUSE-RELEASE: LEAVE_VIEW goes out once — on the app's end, and also when the process dies under the view (SIGHUP/uncaught exception).
  const leaveGuard = guardLeave({ proc: realProcess, write: (text) => { process.stdout.write(text); }, bytes: LEAVE_VIEW });
  process.stdout.write(ENTER_VIEW);
  process.stdin.setRawMode(true);
  process.stdin.resume();
  process.stdin.on('data', onKey);
  process.stdout.on('resize', onResize);
  const unpublish = line ? publishLine(elanousStateRoot(), line, process.env.SSH_CONNECTION ? 'els over ssh' : 'els here', (error) => debug.log('els', 'line-publish-failed', { error: String(error) })) : undefined;
  void app.start(initialPane);
  return app.done.then(async ({ code, message, relaunch }) => {
    await pictures?.leave(2_000);
    await line?.settle(1_000);
    unpublish?.();
    process.stdin.off('data', onKey);
    process.stdout.off('resize', onResize);
    try { process.stdin.setRawMode(false); } catch { /* not a TTY any more */ }
    process.stdin.pause();
    leaveGuard.leave();
    try { debug.flush(); } catch { /* the log sink is best effort */ }
    if (relaunch) {
      try { workerRegistryReader?.close(); } catch { /* the replacement releases the handle */ }
      const env = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined));
      env[RELAUNCH_VIEW_ENV] = JSON.stringify(relaunch);
      env.ELANOUS_STATE_DIR = elanousStateRoot();
      const why = execInPlace([...command, ...process.argv.slice(2)], env);
      debug.log('els', 'client-relaunch-failed', { why });
      return runAppView(sidebar, initialPane, tile, relaunch);
    }
    if (message) process.stderr.write(`${message}\n`);
    return code;
  });
}

/** The view's own memory: <state>/els/ui.json = { sidebar, lastPane, groupFolds, activeOnly, splits }. A missing or unreadable file is «nothing remembered». */
function viewMemory(): AttachAppDeps['memory'] {
  const file = join(elanousStateRoot(), 'els', 'ui.json');
  return {
    load: () => {
      try {
        const parsed = JSON.parse(readFileSync(file, 'utf8')) as { sidebar?: unknown; lastPane?: unknown; groupFolds?: unknown; activeOnly?: unknown; splits?: unknown };
        // ELS-RIGHTCLICK-SPLIT: each tab's split tree, read back raw — the attach app validates every tree (pane-split parseSplitTree).
        const splits = parsed.splits && typeof parsed.splits === 'object' && !Array.isArray(parsed.splits) ? parsed.splits as Record<string, unknown> : undefined;
        const folds = parsed.groupFolds && typeof parsed.groupFolds === 'object' ? Object.fromEntries(Object.entries(parsed.groupFolds as Record<string, unknown>).filter(([, v]) => typeof v === 'boolean')) as Record<string, boolean> : undefined;
        return { ...(typeof parsed.sidebar === 'boolean' ? { sidebar: parsed.sidebar } : {}), ...(typeof parsed.lastPane === 'string' ? { lastPane: parsed.lastPane } : {}), ...(folds ? { groupFolds: folds } : {}), ...(parsed.activeOnly === true ? { activeOnly: true } : {}), ...(splits ? { splits } : {}) };
      } catch { return {}; }
    },
    save: (state) => {
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
      const temp = `${file}.${process.pid}.tmp`;
      writeFileSync(temp, `${JSON.stringify(state)}\n`, { mode: 0o600 });
      renameSync(temp, file);
    },
  };
}

/** FEDERATION-ONE-SHOT-UP: the els doors `eln federation export|up` drive — the federated list (every host), the owner credential
 *  a person's terminal adopts, the seat-registry sync after tabs open, and remote pane creation (`els new --host`). */
export const elsFederationDoors = {
  list: async (): Promise<{ exitCode: number; message: string }> => federation().list(),
  adoptOwner: (): void => adoptOwnerCredential(),
  syncSeatRegistry: async (opened: ReadonlySet<string>): Promise<void> => { await syncSeatRegistry(opened); },
};

export interface CliRemoteUpdateWiring {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly sender: () => string | null;
  readonly writeStderr: (line: string) => void;
  readonly transport?: RemoteUpdateTransport;
}

/** UNIDENTIFIED-TABS-OWNER: exact `els-cli` → `runRemoteUpdate` actor-resolution and invalid-actor diagnostic bridge. */
export function invokeCliRemoteUpdate(
  registered: FederatedHost,
  panes: readonly UpdatePane[],
  desired: string,
  wiring: CliRemoteUpdateWiring,
): ReturnType<typeof runRemoteUpdate> {
  const emit = (message: string) => wiring.writeStderr(`els update-all: ${message}\n`);
  const actor = remoteUpdateActor(wiring.env, wiring.sender(), emit);
  return runRemoteUpdate(registered, panes, desired, emit, actor, wiring.transport ? { transport: wiring.transport } : undefined);
}
