// els app view (ELS-ATTACH-VIEW stage 3): the herdr-shaped screen. Left: workspaces and their panes with status marks;
// middle: the selected pane live (colours, cursor); bottom: one status line. The terminal, the socket and the clock come in
// as `deps`, so the same logic runs under a real terminal and under tests. The app is a client: closing it (ctrl+b q)
// leaves the server and every pane as they were.

export { runUiLint } from './ui-lint.js';
import { buildAttachLayoutReport } from './attach-layout-report.js';
import type { ClientLayout, LayoutWatch } from './client-layout.js';
import { createSizeReassert } from './local-viewer-size.js';
import { buttonsLayout, hitButton } from './attach-buttons.js';
import { planVoice, type VoiceDoor } from './voice-control.js';
import { createVoicePopup } from './voice-popup.js';
import { createNewTabPrompt } from './new-tab-prompt.js';
import { verifyWorkspaceListingForRetry } from './reopen-fail-closed-policy.js';
import { createMoveTabPicker } from './move-tab-picker.js';
import { tabName } from './space-tabs-view.js';
import { basename, dirname, join } from 'node:path';
import { elsJournalPath } from './journal.js';
import { readActiveBaton } from './baton.js';
import { isRestartAnnounced, isServerAway, noteAfterFrame, RECONNECT_NOTE, type AttachFrame, type AttachHandlers, type Attached } from './attach-client.js';
import { createInputHold, createReconnectGate, giveUpMessage, loadReconnectPolicy, type ReconnectPolicy } from './reconnect.js';
import { createKeyRouter, type KeyAction } from './attach-keys.js';
import { AFTER_PREFIX, tileActionOf, type ShortcutContext } from './key-bindings.js';
import { composeView, emptyCoordinatorSpaces, emptyRemoteCoordinators, FIRST_RUN_HINT, maxSubagentHeaderRows, NARROW_BELOW_COLS, SIDE_HIDDEN_HINT, parsePaneRows, parseRemoteRows, hostReachVerdict, sidebarWidthFor, type DialogBox, type PaneRow } from './attach-view.js';
import { withLoopStates } from './loop-agents.js';
import { createActiveIdleGrace } from './active-idle-grace.js';
import { buildTabDropdown, layoutSpaceList, isActiveSeat, isSideWorkerRow, spaceTabKey, buildTabRow, dropdownTargets, logicalSpaceRows, withCommands, type DropdownTarget } from './space-tabs-view.js';
import { WORKER_GROUP_FOLDED_BY_DEFAULT, workerGroupKey } from './side-workers.js';
import { interpretMouse, paneMouseBytes, wheelBytes, type MouseLayout, type MouseReport } from './attach-mouse.js';
import type { WheelRoute } from '../pty-shell/registry.js';
import { clampCell, copyText, highlightSelection, selectionText, type PaneSelection } from './pane-selection.js';
import { withNewDefaults } from './cli-args.js';
import type { ElsResult } from './core.js';
import type { ElsRequest } from './protocol.js';
import { closeLayer, emptyStack, focusLayer, focusTop, updateLayer, visibleLayers, type OverlayLayer, type OverlayStack } from './overlay-stack.js';
import { composeLayers, createLayerPainter, overlayMouse, type LayerRenderer } from './overlay-compose.js';
import type { KeyAnswer, OpenAnswer } from './elements/element.js';
import { openCommand, type FilesOpen } from './elements/files-view.js';
import { createRightViews, resizedWant, rightNeedsCols, rightWidthFor, type RightAnswer, type RightViewDef, type RightViewDeps } from './right-panel.js';
import { loadRightPanelPolicy, type RightPanelPolicy } from './right-panel-policy.js';
import { RIGHT_VIEWS } from './right-views/index.js';
export { liveRightPanelDeps } from './right-views/live.js';
import { SIDE_SHELL_TITLE, SIDE_SHELL_WS } from './right-views/shell.js';
import { missionLine, type MissionSummary } from './side-mission.js';
import { createPopupTerm, isPopupRow } from './popup-term-client.js';
import { popupLayoutPolicy } from './popup-layout-policy.js';
import { POPUP_WS } from './elements/term.js';
import { canSplit, treeMinCols, dividerAt, dragDivider, equalize, leafAt, leavesOf, parseSplitTree, pruneTree, removeLeaf, splitGeometry, splitLeaf, SPLIT_WS, type DividerRect, type PaneSplitPolicy, type SplitGeometry, type SplitSide, type SplitTree } from './pane-split.js';
import { loadPaneSplitPolicy } from './pane-split-policy.js';
import { openPaneMenu, paneMenuBox, paneMenuHit, paneMenuItems, paneMenuKey, tabMenuItems, type PaneMenuAction, type PaneMenuState } from './pane-menu.js';
import { createSplitPanes } from './split-panes-client.js';
import { loadLayoutModes, resolveLayoutModes, type LayoutModeAnswer, type LayoutModesTable } from './layout-modes.js';
import { splitKeys } from './list-scroll.js';
import { resolveLayerRect, shownIn } from './overlay-stack.js';
import { nextAutoPageState, spaceFocusForWorkspace, stepPage, visibleSpaceIds } from './tile-space-paging.js';
import { assignSlots, drawTileFrame, modelOf, parseStageFeed, spaceTile, stageHeader, stageLane, stageRibbon, tileLayout, type StageFeed, moveFocus, tileGrid, MAX_TILES, TILE_REFRESH_MS, type TileFrameInput, type TileGridSpec, type TileInput, filterTileRows, tileFilterTags, tileScopeCycle, tileScopeStepUp, type TileScopeLevel } from './tile-view.js';
import { boundTileScreen, createTileFpsTuner } from './tile-fps.js';
import { createRemoteTilePoller } from './tile-remote-live.js';
import { isOpFaceSeat } from '../seat/director-seat.js';

/** ELS-STALE-CLIENT: the one-line hint while this client is older than the server it talks to. */
export const STALE_CLIENT_HINT = 'Update ready · restarting when idle';
/** REMOTE-PANE-SIZE: a terminal drag fires many SIGWINCHes; the remote holder gets the size once it settles. */
export const REMOTE_RESIZE_DEBOUNCE_MS = 150;

/** Keep shared legacy layers and this attach's layers; never route input to another viewer's popup. */
export function overlaysForViewer(stack: OverlayStack, viewerId?: string): OverlayStack {
  if (!viewerId) return stack;
  const layers = stack.layers.filter((layer) => {
    const owner = (layer as OverlayLayer & { ownerViewerId?: string }).ownerViewerId;
    return !owner || owner === viewerId;
  });
  const ids = new Set(layers.map((layer) => layer.id));
  return { ...stack, layers, focus: stack.focus.filter((id) => ids.has(id)) };
}

export function otherViewerOverlayHint(stack: OverlayStack, viewerId: string | undefined, workspace: string | undefined): string {
  if (!viewerId || !workspace) return '';
  return stack.layers.some((layer) => {
    const owner = (layer as OverlayLayer & { ownerViewerId?: string }).ownerViewerId;
    return !!owner && owner !== viewerId && shownIn(layer, workspace);
  }) ? '다른 기기에서 열림' : '';
}

/** True when the server's `ls` answer reports a different, NEWER build than this client's own (unknown = not stale). */
export function clientIsStale(own: { readonly sha: string; readonly builtAt?: number }, lsMessage: string): boolean {
  let server: { sha?: unknown; builtAt?: unknown } | undefined;
  try { server = (JSON.parse(lsMessage) as { serverBuild?: { sha?: unknown; builtAt?: unknown } }).serverBuild; } catch { return false; }
  if (!server || typeof server.sha !== 'string' || !server.sha || !own.sha || server.sha === own.sha) return false;
  return typeof server.builtAt === 'number' && typeof own.builtAt === 'number' && server.builtAt > own.builtAt;
}

export interface RelaunchView {
  readonly pane?: string;
  readonly sidebar?: boolean;
  readonly remote?: boolean;
  readonly emptyWorkspace?: string;
  readonly splitPane?: string;
  readonly back?: number;
  readonly right?: { readonly view?: string; readonly cols: number; readonly focused: boolean };
  readonly tile?: { level: TileScopeLevel; workspace?: string; page: number; focus: number; active: boolean; remote: boolean };
}

export interface AttachAppDeps {
  readonly request: (request: ElsRequest) => Promise<ElsResult>;
  readonly attach: (pane: string, size: { cols: number; rows: number }, handlers: AttachHandlers) => Attached;
  readonly write: (text: string) => void;
  readonly size: () => { cols: number; rows: number };
  readonly cwd: string;
  readonly buildLabel?: string;
  /** ELS-STALE-CLIENT: this client's own build (fixed for the life of the process — a running client never updates). */
  readonly relaunch?: {
    readonly idleMs: number;
    readonly resume?: RelaunchView;
    readonly prepare: (sha: string) => Promise<boolean>;
  };
  readonly ownBuild?: { readonly sha: string; readonly builtAt?: number };
  /** Override the local active baton lookup for isolated view tests. */
  readonly actingSeat?: () => string | undefined;
  readonly env: Readonly<Record<string, string | undefined>>;
  /** ELS-PANE-COPY: put a pane selection on the clipboard (absent = pbcopy on a local Mac, else OSC 52 through `write`). */
  readonly copy?: (text: string) => void;
  readonly setInterval: (callback: () => void, ms: number) => unknown;
  readonly clearInterval: (handle: unknown) => void;
  readonly schedulePopupHint?: (callback: () => void, ms: number) => () => void;
  readonly pollMs: number;
  /** What a chat pane runs: this install's `elanous` (the same program `eln` is). */
  readonly chatCommand: readonly string[];
  /** ELS-VOICE-CONTROL-POPUP: a cheap one-shot model call for ctrl+b : (absent = the rules read the words). */
  readonly voiceModel?: (prompt: string) => Promise<string | null>;
  /** The view's own memory (side list open or closed, the last pane) — read once at start, written when it changes. */
  readonly memory: { readonly load: () => { sidebar?: boolean; lastPane?: string; groupFolds?: Record<string, boolean>; activeOnly?: boolean; splits?: Record<string, unknown> }; readonly save: (state: { sidebar: boolean; lastPane?: string; groupFolds?: Record<string, boolean>; activeOnly?: boolean; splits?: Record<string, unknown> }) => void };
  /** ELS-RIGHTCLICK-SPLIT: the in-tab split's numbers (absent = graphs/policies/els-pane-split.yaml). */
  readonly splitPolicy?: PaneSplitPolicy;
  /** ELS-LAYOUT-MODES: how the modes combine (absent = graphs/policies/els-layout-modes.yaml). */
  readonly layoutModes?: LayoutModesTable;
  /** Operator log (elanous logs · surface els): the split menu and the side tab say what they did and from which input. */
  readonly log?: (event: string, data: Record<string, unknown>) => void;
  /** ELS-RIGHT-SIDETAB: the right slot's views (default RIGHT_VIEWS), the one it shows first (config els.rightView) and the
   *  remote file reads for a remote tab (the popup's ssh source; absent = «remote — not available»). */
  readonly rightViews?: readonly RightViewDef[];
  readonly rightView?: string;
  readonly remoteFiles?: RightViewDeps['remoteFiles'];
  /** The panel's size rules (absent = graphs/policies/els-right-panel.yaml). */
  readonly rightPolicy?: RightPanelPolicy;
  /** The Obsidian vault root (config obsidian.vault) for the side panel's Obsidian view. */
  readonly vault?: () => string | undefined;
  /** `--side` / `--no-side`; absent = what was remembered, else open (els) */
  readonly sidebar?: boolean;
  /**
   * The panes of other hosts (registered els hosts and `herdr`), read-only: the federated list and the federated read.
   * They join the same left list under «⇄host …»; selecting one shows its screen (polled), typing into it is refused
   * (input goes through `els do`). Absent = a local-only view.
   */
  /** ELS-TILE-MODE: open in tile mode — every pane of `ws` (absent = the selected pane's workspace) as a live grid. */
  readonly tile?: { readonly ws?: string; readonly grid?: TileGridSpec;
    /** ALL mode (every pane of every space, space→tab order) · SPACES mode (one tile per space) · --active (working only) ·
     *  remote false = local panes only · autoPageMs = ① auto-advance pages. */
    readonly all?: boolean; readonly spaces?: boolean; readonly active?: boolean; readonly remote?: boolean; readonly autoPageMs?: number;
    /** ELS-TILE-REMOTE-LIVE: optional per-pane remote polling cadence & timeout overrides (defaults from els-tile-fps.yaml). */
    readonly remotePollIntervalMs?: number; readonly remoteReadTimeoutMs?: number;
    /** ELS-TILE-STAGE: staged demo layout; `readFeed` returns the conductor's feed file text (JSON lines), polled with the tiles. */
    readonly stage?: { readonly readFeed?: () => string | undefined } };
  readonly now?: () => number;
  /** ELS-CLIENT-RECONNECT-ON-SERVER-RESTART: the retry schedule, give-up window and typed-key hold while the server is away
   *  (absent = graphs/policies/els-reconnect.yaml). */
  readonly reconnect?: ReconnectPolicy;
  /** GOAL-ORCHESTRATION-NL: a goal run that just started in this els (its workspace + stage feed). A new key switches the
   *  window to the staged tile view of that workspace — the orchestration cascades in front of the person. */
  readonly stageWatch?: (workspaces: readonly string[]) => { readonly key: string; readonly ws: string; readonly readFeed: () => string | undefined } | undefined;
  /** SIDETAB-LOOP-AGENTS-UNDER-SPACE: loop-agent facts for the heartbeat rows (cached registry read; absent = plain rows). */
  readonly loopFacts?: import('./loop-agents.js').LoopFactsSource;
  /** SUBAGENT-WORKING-UX: canonical Worker Registry projection shared across header, left list, TUI, and PWA. */
  readonly subagentUx?: () => import('../nexus/worker-registry/subagent-ux.js').SubagentUxProjection | undefined;
  /** ELS-ZAXIS S2: the els server's overlay stack, pushed on change (never polled). The client draws it and routes input through
   *  it but never edits its copy: a click or Esc goes back to the server as an act. Absent = no overlays (an older server, tests). */
  readonly overlays?: OverlayDeps;
  /** REMOTE-HAND-HND-POOL: seat-roles.yaml `display` names («HAND-07» · «🛰️ HAND-21 · minim5») and the hands' home space for a
   *  remote hand whose host names none. Absent = plain ids, remote hands homed by their own space name only (tests). */
  readonly seatDisplay?: { readonly name: (seat: string, host?: string) => string | undefined; readonly hands?: { readonly isHand: (seat: string) => boolean; readonly home: string } };
  readonly remote?: { readonly list: () => Promise<ElsResult>; readonly read: (address: string) => Promise<ElsResult>;
    /** REMOTE-PANE-SIZE: set the remote pane's PTY to this viewer's pane area (the remote SIGWINCH). */
    readonly resize?: (address: string, cols: number, rows: number) => Promise<ElsResult>;
    /** ELS-REMOTE-LS-TOLERANCE (graphs/policies/els-remote-ls.yaml): the remote list runs every `pollEveryTicks` local polls, and a
     *  host (or the whole list) is shown down only after `downAfterFailures` failed answers in a row. Absent = every poll · first failure (tests). */
    readonly tolerance?: { readonly pollEveryTicks: number; readonly downAfterFailures: number } };
}

/** ELS-ZAXIS S2: what the app needs from the overlay owner (the els server). */
export interface OverlayDeps {
  readonly viewerId?: string;
  /** Calls `onStack` with the current stack at once and with every newer stack after; `close` ends the stream. */
  readonly watch: (onStack: (stack: OverlayStack) => void, onSide?: LayoutWatch['side']) => { readonly close: () => void; readonly report?: LayoutWatch['report'] };
  /** Ask the server to change the stack (raise/focus on a click, close on Esc). The answer comes back through `watch`. */
  /** May answer (the server's reply, or a promise of it): a `frame` answer naming a `pane` = the new tab to move to. */
  readonly act?: (act: { readonly action: 'close' | 'raise' | 'focus' | 'update' | 'frame' | 'move' | 'resize'; readonly id: string; readonly props?: unknown; readonly frame?: 'next';
    readonly dx?: number; readonly dy?: number; readonly view?: { readonly cols: number; readonly rows: number } }) => unknown;
  /** Element renderers by kind (unknown kinds draw a framed box with their kind). */
  readonly renderers?: Readonly<Record<string, LayerRenderer>>;
  /** Element key reducers by kind: 'consumed' keeps the key, 'pass' hands it down the focus stack. */
  readonly keys?: Readonly<Record<string, (layer: OverlayLayer, bytes: string) => KeyAnswer | OpenAnswer>>;
  /** ELS-POPUP-STYLE: changes when every layer must repaint (the popup style) — part of the paint cache key. */
  readonly paintKey?: () => string;
}

export interface AttachApp {
  /** Resolves with the process exit code and an optional line for stderr when the app ends. */
  readonly done: Promise<{ code: number; message: string; relaunch?: RelaunchView }>;
  readonly start: (pane?: string) => Promise<void>;
  /** Decoded key text from the terminal. */
  readonly key: (text: string) => void;
  readonly resized: () => void;
  /** TERMINAL-PICTURE-ROAD: the pane a paste goes to now; undefined = none takes one (a question is open, a pane that only shows). */
  readonly pasteTarget: () => string | undefined;
  /** Paste a file's path there, as the person's own paste. `moved` = another pane is in front; `wait` = keys are half typed. */
  readonly pastePath: (target: string, path: string) => 'pasted' | 'moved' | 'wait';
}

type Confirm = { readonly what: 'close' | 'close-workspace' | 'quit'; readonly target: string; readonly prompt: string };
/** ELS-TAB-CONTEXT-MENU: the tab menu's width when the split policy could not be read (its labels + hints fit in it). */
const TAB_MENU_FALLBACK_COLS = 30;
/** ELS-TAB-CONTEXT-MENU: the OP seat's tab and the master tabs (graphs/policies/els-master-tabs.yaml) — Close asks once first. */
export const isGuardedTab = (row: Pick<PaneRow, 'remote' | 'seat' | 'master'>): boolean => !row.remote && (isOpFaceSeat(row.seat) || row.master === true);

export function createAttachApp(deps: AttachAppDeps): AttachApp {
  const router = createKeyRouter();
  let rows: PaneRow[] = [];                                      // this host's panes, from the owner
  let popupRows: PaneRow[] = [];                                 // ELS-POPUP-TERM: popup terminal panes (never listed, tabbed or tiled)
  let remoteRows: PaneRow[] = [];                                // other hosts' panes, from the federated list (cached)
  let remoteEmpty: ReturnType<typeof emptyRemoteCoordinators> = [];
  let lastLocal = deps.memory.load().lastPane;                    // the last LOCAL pane: a remote selection is not remembered
  let remoteBusy = false;
  let remoteAgain = false;                                       // ELS-REMOTE-LS-TOLERANCE: a due poll that came while one was in flight
  let remoteTicks = 0;
  let remoteListFailures = 0;                                    // failed whole-list answers in a row
  const hostFailures = new Map<string, number>();                // per host: failed answers in a row
  let remoteStatus = '';
  let readError = '';                                            // the last remote read failure (its own status channel, apart from `note`)
  let readSeq = 0;                                               // the newest remote read; an older answer never paints over it
  let selected: string | undefined;
  let selectedEmpty: string | undefined;
  let emptyHits: readonly { readonly y: number; readonly ws: string }[] = [];
  let wrapped = false;                                           // ELS-ONE-SPACE: `w` wrapped this space's tab cycle — the next `w` steps to the next space
  let staleSha: string | undefined;
  let refreshSha: string | undefined;
  let lastInputAt = (deps.now ?? Date.now)();
  let staleSince = lastInputAt;
  let checkingInstall = false;
  let nextInstallCheck = lastInputAt;
  let resume = deps.relaunch?.resume;
  let staleClient = false;                                       // ELS-STALE-CLIENT: the server runs a newer build than this client
  let lsAnswer = '';                                             // the last `els ls` answer (each pane's command → its tab emoji)
  let ceoPendingRed = 0;                                         // authoritative els owner count; never infer 👀 from queue arrival
  let ceoOldestAgeMs: number | undefined;
  let ceoBadgePane: string | undefined;
  let ceoSideUnavailable = false;
  const remembered = deps.memory.load();
  let sidebarOpen = resume?.sidebar ?? deps.sidebar ?? remembered.sidebar ?? true;
  // ELS-RIGHT-SIDETAB (대표 12-02): the right slot — collapsed at start, its width remembered for the session, focus = keys go to it.
  let rightPolicy: RightPanelPolicy | undefined;
  let rightPolicyError = '';
  try { rightPolicy = deps.rightPolicy ?? loadRightPanelPolicy(); } catch (error) { rightPolicyError = error instanceof Error ? error.message : String(error); }
  let rightOpen = false;
  // ELS-RIGHTCLICK-SPLIT (대표 12-03 17:5x · herdr): a tab holds a split tree — its own pane top-left, shell panes (SPLIT_WS)
  // split off to the right / below. Right-click on a pane opens the split menu; a drag on a divider resizes; the tree (with
  // its ratios) is remembered in ui.json so a reattach or a restart shows the same layout.
  let splitPolicy: PaneSplitPolicy | undefined;
  let splitPolicyError = '';
  try { splitPolicy = deps.splitPolicy ?? loadPaneSplitPolicy(); } catch (error) { splitPolicyError = error instanceof Error ? error.message : String(error); }
  let layoutModes: LayoutModesTable | undefined;
  try { layoutModes = deps.layoutModes ?? loadLayoutModes(); } catch (error) { splitPolicy = undefined; splitPolicyError = error instanceof Error ? error.message : String(error); }
  /** The input that drove the current action (logged with every split-menu action and side-tab open / close). */
  let inputSource: 'mouse' | 'key' = 'key';
  const log = (event: string, data: Record<string, unknown>): void => { try { deps.log?.(event, { ...data, source: inputSource }); } catch { /* logging never breaks the view */ } };
  const splits = new Map<string, SplitTree>();
  for (const [main, raw] of Object.entries(remembered.splits ?? {})) { const tree = parseSplitTree(raw, main); if (tree) splits.set(main, tree); }
  let splitRows: PaneRow[] = [];                                 // the split-off shells (SPLIT_WS — never listed, tabbed or tiled)
  let splitFocus: string | undefined;                            // a split-off pane that has the keys (undefined = the tab's own pane)
  // ELS-TAB-CONTEXT-MENU: `tab` = the menu opened by a right-click on a tab (top row · side list), else the pane's split menu.
  let paneMenu: { state: PaneMenuState; target: string; tab?: true } | undefined;
  let dividerDrag: DividerRect | undefined;
  let lastDividerPress: { split: string; index: number; at: number } | undefined;
  let rightWant = rightPolicy?.defaultCols ?? 0;
  let rightFocus = false;
  let rightShown = 0;                                            // the slot's width as last rendered (0 = not on screen)
  let rightDrag = false;                                         // a left press on the slot's border: motion moves it
  let rightSel = false;                                          // ELS-SIDE-SHELL-PTY-LOOP: a left drag inside the slot's view selects
  let rightRepeatUntil = 0;                                      // tmux repeat-time: < > without ctrl+b until then
  let rightWhere = '';                                           // the tab (pane · host · folder) the views last followed
  let sideShellRows: PaneRow[] = [];                             // the side shell's pane (SIDE_SHELL_WS — never listed)
  // ELS-SIDE-SHELL-PTY-LOOP PR2: from the same listing — each side shell's running mission (the panel head) and the side shell's
  // open approval cards (the status line asks · ctrl+b v / d answers).
  let sideMissions: Record<string, MissionSummary> = {};
  let sideAsks: Array<{ readonly id: string; readonly title: string; readonly tab?: string }> = [];
  // ELS-GROUP-FOLD-CONTROL · ELS-ACTIVE-ONLY-FILTER: the viewer's own fold choices and filter — kept in the view's memory (ui.json).
  const groupFolds = new Map<string, boolean>(Object.entries(remembered.groupFolds ?? {}).filter(([, folded]) => typeof folded === 'boolean'));
  let activeOnly = remembered.activeOnly === true;
  let listMarks: { heads: readonly { y: number; ws: string; folded: boolean }[]; foldAll?: { expand: { y: number; from: number; to: number }; collapse: { y: number; from: number; to: number } }; active?: { y: number; from: number; to: number } } = { heads: [] };
  let agentsGrouped = true;                                     // ELS-AGENTS-GROUPED-TOGGLE-FU (OP #134722 ②): the agents panel's order — session-only (영속화 없음, 첫 판 최소 리스크)
  let frame = '';
  let note = '';
  let confirm: Confirm | undefined;
  let movePicker: { picker: ReturnType<typeof createMoveTabPicker>; tab: string } | undefined;
  let attached: Attached | undefined;
  let generation = 0;
  let timer: unknown;
  let finished = false;
  let escapePending = '';
  let discardEscapeSuffix = false;
  let escapeTimer: ReturnType<typeof setTimeout> | undefined;
  let awaitingServer = false;                                    // D1a: ONLY a server-away end arms the re-attach — a refused/unknown-pane attach never retries
  let focusWrite: Promise<void> = Promise.resolve();
  let emptyFocusInFlight = false;
  let emptyFocusPending: string | undefined;
  let automaticCreateAttempted = false;
  let everListed = false;                                        // D1a: a server lost AFTER a good list is waited out, not the end
  // ELS-CLIENT-RECONNECT-ON-SERVER-RESTART (P0 · 12-05): while the server is away the poll backs off by the YAML schedule and
  // gives up only after the long window; keys typed meanwhile wait for the same pane; the scroll offset is put back.
  const reconnectPolicy = deps.reconnect ?? loadReconnectPolicy();
  const reconnectGate = createReconnectGate(reconnectPolicy, deps.now ?? Date.now);
  const inputHold = createInputHold(reconnectPolicy.inputHoldMaxBytes);
  let restoreBack = 0;                                           // the selected pane's scroll offset when the server went away
  /** The status note while away: the reconnect line, plus how many typed keys wait for the pane. */
  const reconnectNote = (): string => {
    const held = inputHold.size();
    const dropped = inputHold.dropped();
    return held > 0 ? `${RECONNECT_NOTE} · ${held} key${held === 1 ? '' : 's'} held${dropped > 0 ? ` (${dropped} B dropped)` : ''}` : RECONNECT_NOTE;
  };
  /** The server went away (an attach end or a failed poll): one step of the schedule; false = the window is over, the view ended. */
  const serverAway = (reason: string): boolean => {
    reconnectGate.away(reason);
    if (isRestartAnnounced(reason)) reconnectGate.restartAnnounced();
    // A live attach means the server is up (only its list answers late, e.g. under load): never give up while frames can still come.
    if (reconnectGate.expired() && !attached) { finish(1, giveUpMessage(reconnectPolicy, reason)); return false; }
    scheduleRetry();
    return true;
  };
  /** The next try exactly at its YAML time (the poll, gated by the same schedule, never runs it early). A restart the server
   *  announced is tried at once. One timer at a time; cleared when the view ends. A schedule with no wait at all (a test
   *  pack with backoff_initial_ms 0) leaves the retries to the poll — a zero-wait timer would spin. */
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  const scheduleRetry = (): void => {
    if (retryTimer !== undefined || finished || reconnectPolicy.backoffInitialMs <= 0) return;
    const wait = reconnectGate.waitMs();
    retryTimer = setTimeout(() => {
      retryTimer = undefined;
      if (finished || !reconnectGate.isAway() || !reconnectGate.due()) return;
      refresh().catch((error: unknown) => finish(1, `els: ${error instanceof Error ? error.message : String(error)}`));
    }, wait);
    (retryTimer as { unref?: () => void }).unref?.();
  };
  let resolveDone: (result: { code: number; message: string; relaunch?: RelaunchView }) => void = () => {};
  const done = new Promise<{ code: number; message: string; relaunch?: RelaunchView }>((resolve) => { resolveDone = resolve; });

  /** The whole pane area (the tab's own pane when there is no split). */
  const areaSize = (): { cols: number; rows: number } => {
    const { cols, rows: height } = deps.size();
    const left = sidebarWidthFor(cols, sidebarOpen);
    // ELS-ONE-SPACE: one row for the tab row over the pane whenever there is a pane to show.
    const tabRow = everyRow().length > 0 ? 1 : 0;
    const right = rightLayout(cols).width;
    return { cols: Math.max(10, cols - (left ? left + 1 : 0) - (right ? right + 1 : 0)), rows: Math.max(3, height - 1 - tabRow) };
  };
  /** ELS-RIGHTCLICK-SPLIT: the selected tab's split (undefined = one pane) laid out over the pane area. */
  const splitGeo = (): SplitGeometry | undefined => {
    const tree = selected ? splits.get(selected) : undefined;
    if (!tree) return undefined;
    const area = areaSize();
    return splitGeometry(tree, area.cols, area.rows);
  };
  /** The tab's own pane: its leaf when split, else the whole area. */
  const paneSize = (): { cols: number; rows: number } => {
    const main = splitGeo()?.leaves.find((one) => one.pane === selected);
    return main ? { cols: main.w, rows: main.h } : areaSize();
  };
  /** ELS-RIGHT-SIDETAB: the slot's width for this terminal width (0 = collapsed or hidden because the main pane needs the room). */
  const rightLayout = (cols: number): { width: number; forced: boolean } => {
    const left = sidebarWidthFor(cols, sidebarOpen);
    if (!rightPolicy) return { width: 0, forced: false };
    // ELS-LAYOUT-MODES side_yields_to_split: with a split tab the main area must keep the whole tree at its minimum — the side
    // tab is hidden (forced, with its usual «needs N columns» note) before any split shell goes below min_cols.
    const tree = selected ? splits.get(selected) : undefined;
    const keep = tree && splitPolicy && layoutModes?.sideYieldsToSplit ? Math.max(rightPolicy.mainMinCols, treeMinCols(tree, splitPolicy)) : rightPolicy.mainMinCols;
    return rightWidthFor(cols, left ? left + 1 : 0, rightOpen, rightWant, NARROW_BELOW_COLS, keep === rightPolicy.mainMinCols ? rightPolicy : { ...rightPolicy, mainMinCols: keep });
  };
  // REMOTE-PANE-SIZE: the focused viewer's pane area goes to the remote holder on select and on every terminal resize,
  // debounced (a drag fires many SIGWINCHes); the same size is not sent twice for the same pane.
  let remoteSizeTimer: ReturnType<typeof setTimeout> | undefined;
  let remoteSizeSent = '';
  const pushRemoteSize = (): void => {
    if (!deps.remote?.resize) return;
    if (remoteSizeTimer) clearTimeout(remoteSizeTimer);
    remoteSizeTimer = setTimeout(() => {
      remoteSizeTimer = undefined;
      const row = current();
      if (finished || !row?.remote) return;
      const size = paneSize();
      const key = `${row.pane} ${size.cols}x${size.rows}`;
      if (key === remoteSizeSent) return;
      remoteSizeSent = key;
      void deps.remote!.resize!(row.pane, size.cols, size.rows).then((answer) => { if (answer.exitCode !== 0) remoteSizeSent = ''; }, () => { remoteSizeSent = ''; });
    }, REMOTE_RESIZE_DEBOUNCE_MS);
  };
  // ELS-PANE-HEIGHT r2: the focused view puts its pane rect back when the frames say the PTY is another size.
  const sizeReassert = createSizeReassert({ send: (size) => { const now = paneSize(); if (attached && now.cols === size.cols && now.rows === size.rows) attached.resize(size.cols, size.rows); } });
  const remember = (): void => {
    if (selected && !remoteRows.some((row) => row.pane === selected)) lastLocal = selected;
    try { deps.memory.save({ sidebar: sidebarOpen, ...(lastLocal ? { lastPane: lastLocal } : {}), ...(groupFolds.size > 0 ? { groupFolds: Object.fromEntries(groupFolds) } : {}), ...(activeOnly ? { activeOnly } : {}), ...(splits.size > 0 ? { splits: Object.fromEntries(splits) } : {}) }); } catch { /* the view works without its memory */ }
  };
  // SIDETAB-LOOP-AGENTS-FU: a loop tab's state = its trigger's (exception → failed/red) in the side list, tab row and tiles.
  // REMOTE-HAND-HND-POOL ③: the display name rides on the row (the view draws it instead of the id · the id stays the key).
  const withDisplay = (list: PaneRow[]): PaneRow[] => {
    const name = deps.seatDisplay?.name;
    if (!name) return list;
    return list.map((row) => { const display = row.seat ? name(row.seat, row.remote) : undefined; return display ? { ...row, display } : row; });
  };
  const everyRow = (): PaneRow[] => withLoopStates([...rows, ...remoteRows], deps.loopFacts?.facts());
  // ELS-MOUSE (OP #100984): 마우스 해석용 마지막 배치 + 스크롤백 히스토리/오프셋
  // ELS-NARROW-TAB-DROPDOWN: under NARROW_BELOW_COLS the top row is «emoji tab ▾»; open, the tab list is drawn under it.
  let dropdown = false;
  let dropCursor: DropdownTarget | undefined;
  let dropHits: readonly ({ readonly y: number } & DropdownTarget)[] = [];
  const emptySpaces = () => [...emptyCoordinatorSpaces(lsAnswer, rows), ...remoteEmpty];
  const selectedEmptySpace = (): { wsId: string; name: string; remote?: string } | undefined => emptySpaces().find((space) => space.wsId === selectedEmpty);
  const localCreationTarget = () => {
    const empty = selectedEmptySpace();
    return empty ? (empty.remote ? undefined : empty.wsId) : current() && !current()!.remote ? current()!.workspace : undefined;
  };
  const narrow = (): boolean => deps.size().cols < NARROW_BELOW_COLS;
  let mouseLayout: MouseLayout = { cols: 0, rows: 0, sidebarWidth: 0, sidebar: [], tabs: [] };
  // ELS-SCROLL-MOUSE: the person's own scroll of the side list (first item) and the tab row (first tab); undefined = follow
  // the selection. A new selection drops both, so the selected item is always brought back into view.
  let listTop: number | undefined;
  let tabFirst: number | undefined;
  let listScroll: { start: number; total: number; room: number } | undefined;
  let spacesTop: number | undefined;   // ELS-SIDE-SPLIT-SCROLL: the spaces region's own offset (undefined = keep the selected space in view)
  let spacesScroll: { start: number; total: number; room: number } | undefined;
  const scrollSpaces = (to: number): void => { if (!spacesScroll) return; spacesTop = Math.max(0, Math.min(spacesScroll.total - spacesScroll.room, to)); render(); };
  let tabScroll: { first: number; count: number; more: boolean } | undefined;
  const scrollList = (to: number): void => { if (!listScroll) return; listTop = Math.max(0, Math.min(listScroll.total - listScroll.room, to)); render(); };
  const scrollTabs = (delta: number): void => { if (!tabScroll || (delta > 0 && !tabScroll.more) || (delta < 0 && tabScroll.first === 0)) return; tabFirst = Math.max(0, Math.min(tabScroll.count - 1, tabScroll.first + delta)); render(); };
  let scroll = 0;                // lines the shown frame is above the live bottom (told by the server's frame)
  let wheelPassthrough = false;
  let wheelRoute: WheelRoute = 'host';   // ELS-WHEEL-HISTORY: this frame's full wheel route (mouse report · ↑/↓ · els scrollback)   // ELS-WHEEL-SCROLLBACK (OP #136704): this frame's pane takes the wheel as bytes (alternate screen + its own mouse)
  // ELS-MOUSE-RELEASE (JUD-B #111750): a release follows its press. The press the app consumed (tab/list/⏏✕ click, wheel
  // excluded — it has no release) is answered by swallowing its release; a press that went to the pane program is answered by
  // passing its release to the pane too, wherever the pointer is let go — the pane saw the press and waits for the release.
  let pressConsumed = false;
  // ELS-PANE-COPY (대표 12-02 · herdr selection.rs): a left drag inside a pane that does not track its own mouse is the view's
  // own selection, clamped to the pane rect, copied on release — the side list and the tab row never ride along.
  let paneSel: PaneSelection | undefined;
  let paneTop = 0;                                                // the tab row over the pane (0 or 1), as last rendered
  const paneTracksMouse = (): boolean => wheelRoute === 'mouse-sgr' || wheelRoute === 'mouse-x10';
  const paneRect = (): { left: number; top: number; cols: number; rows: number } => {
    const left = mouseLayout.sidebarWidth > 0 ? mouseLayout.sidebarWidth + 1 : 0;
    const main = splitGeo()?.leaves.find((one) => one.pane === selected);   // ELS-RIGHTCLICK-SPLIT: a selection stays in the tab's own leaf
    if (main) return { left: left + main.x, top: paneTop + main.y, cols: main.w, rows: main.h };
    return { left, top: paneTop, cols: Math.max(1, mouseLayout.cols - left - (rightShown ? rightShown + 1 : 0)), rows: Math.max(1, mouseLayout.rows - 1 - paneTop) };
  };
  // ELS-DRAG-SELECT-OFFSET: a report for a pane program that takes the mouse itself goes at PANE cells, never raw screen cells.
  const paneBytes = (report: MouseReport): string => paneMouseBytes(report, wheelRoute, paneRect());
  const paneCell = (report: MouseReport) => { const rect = paneRect(); return clampCell({ row: report.y - 1 - rect.top, col: report.x - 1 - rect.left }, rect.cols, rect.rows); };
  const shownFrame = (): string => paneSel?.dragged ? highlightSelection(frame, paneSel, paneRect().cols) : frame;
  // ELS-POPUP-MOVE/RESIZE (대표 11-26 B2): a press on a layer's title row (or its bottom-right corner) and the release at
  // another cell = a drag. Only the SGR press/release reports the app already receives — no mouse mode is turned on.
  let layerDrag: { readonly id: string; readonly mode: 'move' | 'resize'; readonly x: number; readonly y: number } | undefined;
  const layerView = (): { cols: number; rows: number } => ({ cols: deps.size().cols, rows: deps.size().rows - 1 });
  const handleMouse = (report: MouseReport): void => {
    const motion = (report.button & 0x20) !== 0 && (report.button & 0x40) === 0;
    // ELS-RIGHTCLICK-SPLIT: the open menu, a divider drag, a split-off pane and a right-click on a pane come first.
    if (!dropdown && splitMouse(report, motion, (report.button & 0x40) !== 0)) return;
    // ELS-RIGHT-SIDETAB: a press on the slot's border moved by the pointer (tmux / vim: drag the separator), released anywhere.
    if (rightDrag) {
      if (report.release) { rightDrag = false; pressConsumed = false; return; }
      if (motion && rightPolicy) { const cols = mouseLayout.cols; const want = resizedWant(cols - report.x, 0, rightPolicy); if (want !== rightWant) { rightWant = want; relayout(); } return; }
      rightDrag = false;
    }
    // ELS-SIDE-SHELL-PTY-LOOP: a drag that started in the slot's view stays the view's (clamped to the slot), copied on release
    // and kept for ctrl+b y (attach to the eln tab).
    if (rightSel) {
      const view = rightViews.current();
      const border = mouseLayout.cols - rightShown;
      const at = { row: Math.max(1, Math.min(mouseLayout.rows - 2, report.y - 1)), col: Math.max(0, Math.min(rightShown - 1, report.x - border - 1)) };
      if (motion) { view?.select?.('move', at); render(true); return; }
      if (report.release) {
        rightSel = false; pressConsumed = false;
        const text = view?.select?.('end', at);
        if (text) { try { (deps.copy ?? ((copied: string) => copyText(copied, deps.env, deps.write)))(text); note = `Copied ${[...text].length} characters · ctrl+b y attaches it to the eln tab`; } catch { note = 'Copy failed · ctrl+b y attaches it to the eln tab'; } }
        render(true); return;
      }
      rightSel = false;
    }
    if (paneSel) {
      if (motion) { paneSel = { ...paneSel, cursor: paneCell(report), dragged: true }; render(true); return; }
      if (report.release) {
        const sel = paneSel;
        paneSel = undefined; pressConsumed = false;
        if (sel.dragged) {
          const text = selectionText(frame, sel, paneRect().cols);
          if (text) { try { (deps.copy ?? ((copied: string) => copyText(copied, deps.env, deps.write)))(text); note = `Copied ${[...text].length} characters`; } catch { note = 'Copy failed'; } }
        }
        render(true); return;
      }
      paneSel = undefined;                                         // another press: the old gesture is over
    }
    // A drag report (1002) outside a selection: the pane program's own drag when it saw the press, else nothing.
    if (motion) { if (!pressConsumed && paneTracksMouse() && attached && !layerDrag) attached.input(paneBytes(report)); return; }
    if (report.release) {
      const swallow = pressConsumed;
      pressConsumed = false;
      const drag = layerDrag;
      layerDrag = undefined;
      if (drag && (report.x !== drag.x || report.y !== drag.y)) deps.overlays?.act?.({ action: drag.mode, id: drag.id, dx: report.x - drag.x, dy: report.y - drag.y, view: layerView() });
      if (!swallow && attached) attached.input(paneBytes(report));
      return;
    }
    const wheel = (report.button & 0x40) !== 0;
    // ELS-ZAXIS S2: overlay layers are above everything but the status line — z-order hit test first. A click on a layer is the
    // layer's (asked of the server: raise + focus); outside a blocking layer it is swallowed; otherwise it falls through to
    // the tabs, the side list and the pane exactly as before. focus:'none' layers (toasts) are always clicked through.
    if (overlay.layers.length) {
      const hit = overlayMouse(popupPaintStack(), { cols: mouseLayout.cols, rows: mouseLayout.rows - 1 }, report.x, report.y, overlayWs());
      // A wheel over a layer belongs to the layer: three rows up/down for the focused one, swallowed otherwise (it never
      // scrolls the pane under the popup).
      if (hit && wheel) {
        const top = focusTop(overlay, overlayWs());
        if (hit.kind === 'layer' && top.kind === 'layer' && top.layer.id === hit.layer.id) {
          if (hit.layer.kind === 'term') popupTerm.scroll((report.button & 1) ? -3 : 3);   // ELS-POPUP-TERM: its own scrollback
          else overlayKey((report.button & 1) ? '\u001b[B\u001b[B\u001b[B' : '\u001b[A\u001b[A\u001b[A');   // arrows (main: wheel = arrows)
        }
        return;
      }
      if (hit) {
        pressConsumed = true;
        if (hit.kind === 'layer') {
          baseFocus = false;
          setDeferredPopup(undefined);
          overlay = focusLayer(overlay, hit.layer.id);
          render();
          deps.overlays?.act?.({ action: 'raise', id: hit.layer.id }); deps.overlays?.act?.({ action: 'focus', id: hit.layer.id });
          if (report.button === 0 && hit.local.y === 0) layerDrag = { id: hit.layer.id, mode: 'move', x: report.x, y: report.y };
          else if (report.button === 0 && hit.local.x === hit.box.w - 1 && hit.local.y === hit.box.h - 1) layerDrag = { id: hit.layer.id, mode: 'resize', x: report.x, y: report.y };
        }
        return;
      }
    }
    if (rightShown > 0 && report.y < mouseLayout.rows && !report.release && !motion) {
      const border = mouseLayout.cols - rightShown;              // 1-based column of the slot's │
      if (!wheel && report.button === 0 && report.x === border) { pressConsumed = true; rightDrag = true; return; }
      if (report.x > border) {
        pressConsumed = !wheel;
        const view = rightViews.current();
        if (!view || (!wheel && report.button !== 0)) return;   // the slot takes the press; only a left click or a wheel acts
        if (!wheel && !rightFocus) { rightFocus = true; splitFocus = undefined; view.focus?.(); }
        if (!wheel && view.select && report.y - 1 >= 1) { view.select('start', { row: report.y - 1, col: report.x - border - 1 }); rightSel = true; }
        const answer = view.mouse?.({ row: report.y - 1, col: report.x - border - 1 }, wheel ? ((report.button & 1) ? 1 : -1) : 0, { w: rightShown, h: mouseLayout.rows - 1 });
        if (answer && typeof answer === 'object') void openFromElement(answer.open);
        render(); return;
      }
      if (!wheel && report.button === 0 && rightFocus) { rightFocus = false; rightViews.current()?.blur?.(); render(true); }
    }
    // ELS-EXIT-BG-BUTTONS: a left click on the bottom line hits ⏏ 백그라운드 / ✕ 종료 (the rest of that line does nothing).
    if (report.y === mouseLayout.rows && mouseLayout.rows > 0) {
      pressConsumed = !wheel;
      const hit = report.button === 0 ? hitButton(report.x, mouseLayout.cols) : null;
      if (hit === 'background') finish(0, '');
      else if (hit === 'quit') quitSpace();
      return;
    }
    // ELS-TAB-CONTEXT-MENU: the narrow screen's tab list (the dropdown) takes a right-click on a tab row too — the same menu.
    if (narrow() && dropdown && !wheel && report.button === 2) {
      pressConsumed = true;
      const hit = dropHits.find((one) => one.y === report.y);
      dropdown = false;
      if (!(hit && 'pane' in hit && openTabMenu(hit.pane, report.x - 1, report.y - 1))) render();
      return;
    }
    if (narrow() && !wheel && report.button === 0 && (dropdown || (report.y === 1 && (everyRow().length > 0 || emptySpaces().length > 0)))) {
      pressConsumed = true;                                       // the list (or its top row) takes the press, so it swallows the release too
      if (dropdown) { const hit = dropHits.find((one) => one.y === report.y); dropdown = false; if (hit) { if ('pane' in hit) select(hit.pane); else selectEmpty(hit.ws); } render(); } else openDropdown();
      return;
    }
    const emptyHit = !wheel && report.button === 0 && report.x <= mouseLayout.sidebarWidth
      ? emptyHits.find((hit) => hit.y === report.y) : undefined;
    if (emptyHit) {
      pressConsumed = true;
      selectEmpty(emptyHit.ws); return;
    }
    // ELS-GROUP-FOLD-CONTROL · ELS-ACTIVE-ONLY-FILTER: the side list's own controls take a left click before any selection.
    if (!wheel && report.button === 0 && report.x <= mouseLayout.sidebarWidth) {
      const col = report.x - 1;
      const inBox = (box?: { y: number; from: number; to: number }): boolean => !!box && box.y === report.y && col >= box.from && col < box.to;
      const head = listMarks.heads.find((one) => one.y === report.y);
      if (inBox(listMarks.foldAll?.expand)) { pressConsumed = true; foldEvery(false); return; }
      if (inBox(listMarks.foldAll?.collapse)) { pressConsumed = true; foldEvery(true); return; }
      if (inBox(listMarks.active)) { pressConsumed = true; toggleActive(); return; }
      if (head) { pressConsumed = true; foldGroup(head.ws, !head.folded); return; }
    }
    if (!wheel && report.button === 0 && !paneTracksMouse() && frame) {
      const rect = paneRect();
      if (report.x > rect.left && report.y > rect.top && report.y < mouseLayout.rows) {
        pressConsumed = true;
        paneSel = { anchor: paneCell(report), cursor: paneCell(report), dragged: false };
        return;
      }
    }
    const action = interpretMouse(report, mouseLayout);
    pressConsumed = !wheel && action?.kind !== 'passthrough';
    if (!action) return;
    const leftEdge = chrome?.width ? chrome.width + 1 : 0;
    const rightEdge = rightShown > 0 ? (chrome?.cols ?? deps.size().cols) - rightShown - 1 : (chrome?.cols ?? deps.size().cols);
    if (!wheel && report.button === 0 && report.x > leftEdge && report.x <= rightEdge && chrome?.tabs.subagentHeaderHits?.length) {
      const hitRow = report.y - 2; // 1-based screen y=1 is tabRow; header starts at y=2 (offset 0 is badge, >=1 are rows)
      const hit = chrome.tabs.subagentHeaderHits.find((h) => h.yOffset === hitRow);
      if (hit) { pressConsumed = true; select(hit.pane); return; }
    }
    if (action.kind === 'new-tab') { renameTarget = undefined; steerCapsuleTarget = undefined; dropdown = false; if (!current()?.remote && !selectedEmptySpace()?.remote) newTab.openPrompt(); }
    else if (action.kind === 'select') select(action.pane);
    else if (action.kind === 'tab-menu') { if (!openTabMenu(action.pane, report.x - 1, report.y)) select(action.pane); }
    else if (action.kind === 'list-scroll') scrollList((listScroll?.start ?? 0) + action.delta);
    else if (action.kind === 'list-jump') scrollList(action.start);
    else if (action.kind === 'spaces-scroll') scrollSpaces((spacesScroll?.start ?? 0) + action.delta);
    else if (action.kind === 'spaces-jump') scrollSpaces(action.start);
    else if (action.kind === 'tab-scroll') scrollTabs(action.delta);
    // ELS-WHEEL-SCROLLBACK (OP #136704): a wheel over a pane that tracks its own mouse on an alternate screen belongs to
    // the pane program as bytes — the els scrollback lane is empty there, so scrolling it only eats the wheel.
    // ELS-WHEEL-HISTORY: the frame's wheel route (read from the pane's CURRENT modes) decides — the pane's own mouse
    // report at PANE coordinates, ↑/↓ for alternate scroll, else the els scrollback.
    else if (action.kind === 'scroll') {
      const route = wheelRoute !== 'host' ? wheelRoute : wheelPassthrough ? 'mouse-sgr' : 'host';
      const rect = paneRect();                     // the side list, the tab row and any header rows over the pane
      const bytes = attached ? wheelBytes(route, report.button, report.x - rect.left, report.y - rect.top) : null;
      if (bytes !== null && attached) attached.input(bytes); else scrollPane(action.lines);
    }
    else if (attached) attached.input(paneBytes(report));
    else { note = '원격 pane은 마우스 통과 불가'; render(); }
  };
  const foldGroup = (ws: string, folded: boolean): void => { groupFolds.set(ws, folded); listTop = undefined; remember(); render(); };
  const groupWsIds = (): string[] => [...new Set(everyRow().map((row) => isSideWorkerRow(row) ? workerGroupKey(row.capsuleGroup ?? '') : row.wsId))];
  const foldEvery = (folded: boolean): void => { for (const ws of groupWsIds()) groupFolds.set(ws, folded); listTop = undefined; remember(); render(); };
  const toggleActive = (): void => {
    activeOnly = !activeOnly; listTop = undefined; remember();
    // The selection jumps to the nearest visible (active) entry when the filter hides it.
    const all = everyRow();
    const at = all.findIndex((row) => row.pane === selected);
    const active = (row: PaneRow): boolean => isActiveSeat(row) || activeIdleGrace.has(row);
    if (activeOnly && at >= 0 && !active(all[at]!)) {
      const near = all.map((row, index) => ({ row, d: Math.abs(index - at) })).filter((one) => active(one.row)).sort((a, b) => a.d - b.d)[0];
      if (near) { select(near.row.pane); return; }
    }
    render();
  };
  const openDropdown = (): void => { if (everyRow().length === 0 && emptySpaces().length === 0) return; dropdown = true; dropCursor = selectedEmpty ? { ws: selectedEmpty } : selected ? { pane: selected } : undefined; render(); };
  const dropdownKey = (bytes: string): void => {
    const order = dropdownTargets(withCommands(everyRow(), lsAnswer), emptySpaces());
    const at = Math.max(0, order.findIndex((target) => dropCursor && ('pane' in target ? 'pane' in dropCursor && target.pane === dropCursor.pane : 'ws' in dropCursor && target.ws === dropCursor.ws)));
    if (bytes === '\u001b') dropdown = false;
    else if (bytes === '\r' || bytes === '\n') { dropdown = false; if (dropCursor) { if ('pane' in dropCursor) select(dropCursor.pane); else selectEmpty(dropCursor.ws); } }
    else if (bytes === 'j' || bytes === '\u001b[B') dropCursor = order[Math.min(at + 1, order.length - 1)];
    else if (bytes === 'k' || bytes === '\u001b[A') dropCursor = order[Math.max(at - 1, 0)];
    render();
  };
  const scrollPane = (lines: number): void => {
    if (current()?.remote || !attached) { note = '이 pane 은 스크롤백을 볼 수 없음'; render(); return; }
    attached.scroll(lines);
  };
  const current = (): PaneRow | undefined => everyRow().find((row) => row.pane === selected);

  /** PR2: the side shell card to answer — the selected tab's first, else any. */
  const pendingSideAsk = (): { readonly id: string; readonly title: string; readonly tab?: string } | undefined =>
    sideAsks.find((one) => one.tab !== undefined && one.tab === selected) ?? sideAsks[0];
  const sideAskTitle = (ask: { readonly title: string }): string => ask.title.replace(/^Run in the side shell: /, '');
  const statusText = (): string => {
    if (voice.isOpen()) return voice.line();
    // ELS-STALE-CLIENT: a client started before the last update keeps its old code (live 11-24: a 11-23 client missed the
    // wheel fix) — say so on the one line every screen keeps, until the person restarts it.
    if (staleClient && !confirm && !awaitingServer) return ` ${STALE_CLIENT_HINT}${deps.buildLabel ? ` · ${deps.buildLabel}` : ''} `;
    if (confirm) return ` ${confirm.prompt} · y confirm · any other key cancels `;
    // PR2 (대표 «els 토스트에서 y/n 으로 같은 승인 카드에 답»): a held side shell line waits for a person — say so on the one line
    // every screen keeps until someone answers (here, the Agents row or Telegram).
    const ask = pendingSideAsk();
    if (ask) return ` Approve in side shell: ${sideAskTitle(ask)} — v approve · d reject (ctrl+b) `;
    // ELS-CLIENT-RECONNECT: while the server is away the one line says so first (the scrollback hint would hide it).
    if (note.startsWith(RECONNECT_NOTE)) return ` ${note} `;
    if (scroll > 0) return ` ↑ scrollback ${scroll} lines up · wheel or ctrl+b [ ] to move · type to return `;
    // 출처: seat-state/OP/orders/ELS-FIRST-RUN-UX-1119.md ③ 하단 항상 · UX #38884 — 조용할 때는 FIRST_RUN_HINT 리터럴 한 줄
    if (selectedEmpty) return `${remoteStatus ? `${remoteStatus} · ` : ''}${note || 'Empty workspace — no pane'}`;
    if (!remoteStatus && !note && !readError && !current()?.remote) {
      const cols = deps.size().cols;
      const full = deps.buildLabel ? ` ${deps.buildLabel} · ${FIRST_RUN_HINT.trimStart()}` : FIRST_RUN_HINT;
      if (cols > 100 || Bun.stringWidth(full) + Bun.stringWidth(buttonsLayout(cols).text) <= cols) return full;
      // Keep quit and help visible before less essential commands on narrow terminals.
      return 'ctrl+b q quit · ? help · c new shell · a chat · s list · j/k move · x close';
    }
    if (!remoteStatus && !readError && !current()?.remote) return `${note} · ${FIRST_RUN_HINT}`;
    const row = current();
    // ELS-FIRST-RUN-FU3 ①: the status line is cut to the width — the pane name without its badge, and the read error right
    // after the person's note, so what matters is what stays when a narrow terminal cuts the rest.
    const where = row ? `${row.workspace} ▸ ${row.title.replace(/(\s*\[[^\]]*\])+\s*$/, '')} · ${row.state}${row.remote ? ' · read-only' : ''}` : 'No pane — ctrl+b c for a new one';
    return ` ${note ? `${note} · ` : ''}${readError ? `${readError} · ` : ''}${remoteStatus ? `${remoteStatus} · ` : ''}${where} · q detach `;
  };
  // ELS-TYPING-LATENCY: a pane frame (every echo of a typed key) changes only the pane area. The sidebar, tab row and
  // dropdown come from the listing poll and the person's own actions — those renders recompute them; a frame render
  // reuses the last computed chrome (no listing walk, no baton file read on the typing path).
  let chrome: { cols: number; height: number; width: number; tabs: { line?: string; subagentHeaderLines?: readonly string[]; subagentHeaderHits?: readonly { readonly yOffset: number; readonly pane: string }[] }; overlay?: readonly string[]; sidebar: readonly string[] | null } | undefined;
  // ---- ELS-TILE-MODE: the live grid. Screens come from the server's memory (`tile-frame`), ~2 fps, single-flight; the
  // frame writer repaints only changed rows. Tile mode is read-only: arrows/hjkl move the focus, Enter zooms in.
  let tileMode = false;
  // ELS-ZAXIS S2: the last pushed overlay stack (the server is its only author) and its painter (render cache by layer).
  let overlay: OverlayStack = emptyStack();
  let allViewerOverlays: OverlayStack = emptyStack();
  let popupTyping: { id: string; at: number } | undefined;
  let deferredPopup: { target: string; owner: string; since: number } | undefined;
  let cancelPopupHint: (() => void) | undefined;
  const schedulePopupHint = deps.schedulePopupHint ?? ((callback, ms) => {
    const timer = setTimeout(callback, ms);
    return () => clearTimeout(timer);
  });
  const repaintPopupHint = (): void => {
    if (!deferredPopup) return;
    const ms = popupLayoutPolicy().waitingHintBlinkMs;
    cancelPopupHint = schedulePopupHint(() => {
      render(true);
      repaintPopupHint();
    }, ms - (now() - deferredPopup.since) % ms);
  };
  const setDeferredPopup = (popup: { target: string; owner: string } | undefined): void => {
    cancelPopupHint?.();
    cancelPopupHint = undefined;
    deferredPopup = popup && { ...popup, since: now() };
    repaintPopupHint();
  };
  const submittedPopupFocus = new Map<string, number>();
  let pendingPopupKeysFor: string | undefined;
  const pendingPopupKeys = createInputHold(reconnectPolicy.inputHoldMaxBytes);
  const popupWaitingHint = (): string => {
    if (!deferredPopup) return '';
    const phase = Math.floor((now() - deferredPopup.since) / popupLayoutPolicy().waitingHintBlinkMs);
    return phase % 2 === 0 ? '엔터 대기 · ctrl+b Tab · ' : '';
  };
  const statusWithViewerHint = (): string => {
    const hint = otherViewerOverlayHint(allViewerOverlays, deps.overlays?.viewerId, overlayWs());
    // ELS-SIDE-COLLAPSE (대표 12-02): a hidden side list says so (and how to bring it back) at the head of the status line.
    const hidden = `${popupWaitingHint()}${!sidebarOpen && !narrow() ? `${SIDE_HIDDEN_HINT} · ` : ''}${rightHint()}`;
    return hint ? `${hidden}${hint} · ${statusText()}` : `${hidden}${statusText()}`;
  };
  /** The runtime els recorded for a pane (`els ls` kind: eln · codex · claude …), '' when unknown. */
  const paneKind = (pane: string): string => {
    try { const found = (JSON.parse(lsAnswer) as { panes?: { pane?: unknown; kind?: unknown }[] }).panes?.find((one) => one.pane === pane); return typeof found?.kind === 'string' ? found.kind : ''; } catch { return ''; }
  };
  /** ELS-RIGHT-SIDETAB: the slot's line at the head of the status: who has the keys, or why it is not shown. */
  const rightHint = (): string => {
    if (!rightOpen) return '';
    const cols = deps.size().cols;
    if (rightPolicy && rightLayout(cols).forced) { const left = sidebarWidthFor(cols, sidebarOpen); return `▸ Side panel hidden — needs ${rightNeedsCols(left ? left + 1 : 0, NARROW_BELOW_COLS, rightPolicy)} columns · `; }
    return rightFocus ? `▸ ${rightViews.current()?.title ?? 'Side panel'} has the keys (ctrl+b Tab back) · ` : '';
  };
  let overlayWatch: ReturnType<OverlayDeps['watch']> | undefined;
  let overlayServerRev = -1;
  let baseFocus = false;                                          // A2: ctrl+b Tab gave this view's keys to the pane under the layers
  // ---- ELS-RIGHTCLICK-SPLIT: split-off shells beside the tab's own pane (the menu, the divider drag, the paint).
  const splitPanes = createSplitPanes({
    attach: (pane, size, handlers) => deps.attach(pane, size, handlers),
    render: () => { if (!finished) render(true); },
    ended: (pane) => { if (!finished) dropSplitPane(pane, false); },
    note: (text) => { note = text; if (!finished) render(); },
    read: (pane) => deps.request({ op: 'read', pane }).then((answer) => answer.exitCode === 0 ? answer.message : undefined),
  });
  /** The tab whose tree holds `pane` (a split-off pane belongs to exactly one tab). */
  const splitOwner = (pane: string): string | undefined => [...splits].find(([, tree]) => leavesOf(tree).includes(pane))?.[0];
  /** Take a split-off pane out of its tab (`close` = also end its shell). */
  const dropSplitPane = (pane: string, close: boolean): void => {
    const owner = splitOwner(pane);
    if (owner) { const next = removeLeaf(splits.get(owner), pane); if (next) splits.set(owner, next); else splits.delete(owner); }
    if (splitFocus === pane) splitFocus = undefined;
    if (close) void deps.request({ op: 'close', pane, confirmed: true }).catch(() => undefined);
    remember(); relayout();
  };
  /** The leaf `pane` of the selected tab (the whole area when the tab is not split). */
  const splitLeafOf = (pane: string) => (splitGeo()?.leaves ?? (selected ? [{ pane: selected, x: 0, y: 0, w: areaSize().cols, h: areaSize().rows }] : [])).find((one) => one.pane === pane);
  /** Split `target` (a leaf of the selected tab): a new shell in the target's folder, to its right or below it. */
  const splitPane = async (target: string, side: SplitSide): Promise<void> => {
    const main = selected;
    if (!main || !splitPolicy) { note = splitPolicyError ? `Split unavailable: ${splitPolicyError}` : 'Select a tab to split'; render(); return; }
    const leaf = splitLeafOf(target);
    if (!leaf || !canSplit(leaf, side, splitPolicy)) { note = 'Not enough room to split this pane — widen the terminal'; render(); return; }
    const row = target === main ? current() : splitRows.find((one) => one.pane === target);
    const cwd = row && !row.remote && row.cwd ? row.cwd : deps.env.HOME || deps.cwd;
    const made = await deps.request({ op: 'new', ...withNewDefaults({ command: [], ws: SPLIT_WS, title: 'split' }, deps.env, cwd) })
      .catch((error: unknown): ElsResult => ({ exitCode: 1, message: error instanceof Error ? error.message : String(error) }));
    if (finished) return;
    let pane: unknown;
    try { pane = made.exitCode === 0 ? (JSON.parse(made.message) as { pane?: unknown }).pane : undefined; } catch { pane = undefined; }
    if (typeof pane !== 'string') { note = made.exitCode === 0 ? 'Split failed: no pane' : `Split failed: ${made.message}`; render(); return; }
    // The tab may have changed meanwhile, or its tree with it: split the tree as it is now (the target may be gone).
    const tree = splits.get(main);
    if (!(tree ? leavesOf(tree) : [main]).includes(target)) { void deps.request({ op: 'close', pane, confirmed: true }).catch(() => undefined); note = 'Split cancelled: the pane closed'; render(); return; }
    splits.set(main, splitLeaf(tree, main, target, side, pane));
    if (selected === main) splitFocus = pane;
    await refresh(true).catch(() => false);
    remember(); relayout();
  };
  const runPaneMenu = (action: PaneMenuAction, target: string): void => {
    log('els.pane-menu', { action, target, own: target === selected });
    if (action === 'side-shell') { showRight('shell'); return; }   // the side tab is its own slot — never a split
    if (action === 'split-right' || action === 'split-down') { void splitPane(target, action === 'split-right' ? 'right' : 'down'); return; }
    if (action === 'rename') { act('rename-tab'); return; }
    if (target !== selected) { dropSplitPane(target, true); return; }   // a split-off shell closes at once (like its exit)
    splitFocus = undefined; act('close');                              // the tab's own pane: the usual «close?» confirm
  };
  /** ELS-TAB-CONTEXT-MENU (대표 12-06 15:4x): the menu on a tab (right-click on the top row or a side-list row). Every item is an
   *  existing door: Close = the close request ctrl+b x's «y» sends (the OP / master tab asks once first, as ctrl+b x does);
   *  Rename / Move = ctrl+b , / ctrl+b m on that tab (it is selected first — those doors act on the selected tab). */
  const openTabMenu = (pane: string, x: number, y: number): boolean => {
    const row = everyRow().find((one) => one.pane === pane);
    if (!row || pane.startsWith('capsule:')) return false;        // a capsule line (no pane yet) keeps its plain click
    const local = !row.remote;
    paneMenu = { state: openPaneMenu(tabMenuItems({ canClose: local, canRename: local && !!row.tabId, canMove: local }), x, y), target: pane, tab: true };
    dropdown = false;
    log('els.tab-menu', { action: 'open', target: pane });
    render();
    return true;
  };
  const runTabMenu = (action: PaneMenuAction, target: string): void => {
    log('els.tab-menu', { action, target });
    const row = everyRow().find((one) => one.pane === target);
    if (!row) { note = 'The tab is gone'; render(); return; }
    if (action === 'close') {
      if (row.remote) { note = `⇄${row.remote} tab cannot be closed here — close it on its host`; render(); return; }
      if (isGuardedTab(row)) { confirm = { what: 'close', target: row.pane, prompt: `Close the ${row.seat ?? 'OP'} tab «${row.title}»?` }; render(); return; }
      void settle({ what: 'close', target: row.pane, prompt: '' });
      return;
    }
    if (target !== selected) select(target);
    act(action === 'rename' ? 'rename-tab' : 'move-tab');
  };
  const pickMenu = (menu: { target: string; tab?: true }, action: PaneMenuAction): void => {
    if (menu.tab) runTabMenu(action, menu.target); else runPaneMenu(action, menu.target);
  };
  /** ELS-LAYOUT-MODES: the declared answer for the screen as it is now (the one place combinations are decided). */
  const modeAnswer = (onSplitShell: boolean): LayoutModeAnswer => resolveLayoutModes(layoutModes!, {
    view: tileMode ? 'tile' : 'tab', popup_focused: overlayFocused(), pane_mouse: paneTracksMouse(), on_split_shell: onSplitShell, narrow: narrow(),
  });
  /** Right-click: the menu for the leaf under the pointer (screen cell 0-based). */
  const openSplitMenu = (target: string, x: number, y: number): void => {
    const main = selected;
    if (!main || !splitPolicy) { note = splitPolicyError ? `Split menu unavailable: ${splitPolicyError}` : ''; render(); return; }
    const leaf = splitLeafOf(target);
    const row = current();
    const own = target === main;
    const modes = modeAnswer(!own);
    const items = paneMenuItems({
      canSplitRight: modes.split.enabled && !!leaf && canSplit(leaf, 'right', splitPolicy), canSplitDown: modes.split.enabled && !!leaf && canSplit(leaf, 'down', splitPolicy),
      canRename: own && !!row && !row.remote && !!row.tabId, canClose: !own || (!!row && !row.remote),
      canSideShell: modes.side.enabled && !!rightPolicy,
    });
    paneMenu = { state: openPaneMenu(items, x, y), target };
    log('els.pane-menu', { action: 'open', target, row: modes.row });
    if (modes.split.reason) note = modes.split.reason;             // a greyed split says why, on the status line
    render();
  };
  const menuView = (): { cols: number; rows: number } => ({ cols: deps.size().cols, rows: deps.size().rows - 1 });
  const splitLeft = (): number => mouseLayout.sidebarWidth > 0 ? mouseLayout.sidebarWidth + 1 : 0;
  /** The split-off panes and the dividers as boxes over the pane area (the tab's own pane is the frame under them). */
  const splitBoxes = (): DialogBox[] => {
    const geo = splitGeo();
    const left = splitLeft();
    const boxes: DialogBox[] = [];
    if (!geo) { splitPanes.sync([]); return boxes; }
    const others = geo.leaves.filter((one) => one.pane !== selected);
    splitPanes.sync(others);
    for (const one of others) boxes.push({ x: left + one.x, y: paneTop + one.y, width: one.w, lines: splitPanes.render(one.pane, one.w, one.h) });
    for (const line of geo.dividers) {
      const style = dividerDrag && dividerDrag.split === line.split && dividerDrag.index === line.index ? '\u001b[36m' : '\u001b[2m';
      boxes.push(line.orient === 'v'
        ? { x: left + line.x, y: paneTop + line.y, width: 1, lines: Array.from({ length: line.len }, () => `${style}│\u001b[0m`) }
        : { x: left + line.x, y: paneTop + line.y, width: line.len, lines: [`${style}${'─'.repeat(line.len)}\u001b[0m`] });
    }
    return boxes;
  };
  /** The menu's width: the split policy's (graphs/policies/els-pane-split.yaml); a tab menu still opens when that policy failed. */
  const menuCols = (): number => splitPolicy?.menuCols ?? TAB_MENU_FALLBACK_COLS;
  const menuBoxes = (): DialogBox[] => paneMenu && (splitPolicy || paneMenu.tab) ? [paneMenuBox(paneMenu.state, menuView(), menuCols())] : [];
  /** The focused split-off pane's cursor (screen cell), hidden while the menu is open. undefined = the tab's own cursor. */
  const splitCursor = (): { cursorAt: { x: number; y: number } } | { hideCursor: true } | undefined => {
    if (paneMenu) return { hideCursor: true };
    if (!splitFocus) return undefined;
    const leaf = splitGeo()?.leaves.find((one) => one.pane === splitFocus);
    const at = leaf ? splitPanes.cursor(leaf.pane) : undefined;
    return leaf && at ? { cursorAt: { x: splitLeft() + leaf.x + at.x, y: paneTop + leaf.y + at.y } } : { hideCursor: true };
  };
  /** A mouse report for the split: the open menu, a divider press / drag, a click or wheel in a split-off pane, a right-click on
   *  any pane. true = handled (the rest of handleMouse is skipped). */
  const splitMouse = (report: MouseReport, motion: boolean, wheel: boolean): boolean => {
    if (dividerDrag) {
      if (report.release) { dividerDrag = undefined; pressConsumed = false; remember(); relayout(); return true; }
      if (motion && splitPolicy && selected) {
        const tree = splits.get(selected);
        const pointer = dividerDrag.orient === 'v' ? report.x - 1 - splitLeft() : report.y - 1 - paneTop;
        if (tree) { const next = dragDivider(tree, dividerDrag, pointer, splitPolicy); if (next !== tree) { splits.set(selected, next); relayout(); } }
        return true;
      }
      dividerDrag = undefined;
    }
    if (paneMenu) {
      if (report.release) { pressConsumed = false; return true; }
      if (wheel || motion) return true;
      pressConsumed = true;
      const menu = paneMenu;
      const hit = paneMenuHit(paneMenuBox(menu.state, menuView(), menuCols()), menu.state.items, report.x - 1, report.y - 1);
      if (hit.kind === 'frame') return true;
      paneMenu = undefined;                                       // a pick or a press outside closes it (the press goes nowhere else)
      const item = hit.kind === 'item' ? menu.state.items[hit.index] : undefined;
      if (item?.enabled && report.button === 0) pickMenu(menu, item.action); else render();
      return true;
    }
    if (report.release || motion || !selected || report.y >= mouseLayout.rows) return false;
    if (overlay.layers.length && overlayMouse(popupPaintStack(), { cols: mouseLayout.cols, rows: mouseLayout.rows - 1 }, report.x, report.y, overlayWs())) return false;
    const area = areaSize();
    const ax = report.x - 1 - splitLeft(), ay = report.y - 1 - paneTop;
    if (ax < 0 || ay < 0 || ax >= area.cols || ay >= area.rows) return false;
    const geo = splitGeo();
    if (geo && splitPolicy && !wheel && report.button === 0) {
      const line = dividerAt(geo, ax, ay, splitPolicy.dividerGrab);
      if (line) {
        pressConsumed = true;
        const now = Date.now();
        const again = lastDividerPress !== undefined && lastDividerPress.split === line.split && lastDividerPress.index === line.index && now - lastDividerPress.at <= splitPolicy.doubleClickMs;
        lastDividerPress = again ? undefined : { split: line.split, index: line.index, at: now };
        const tree = splits.get(selected);
        if (again && tree) { splits.set(selected, equalize(tree, line.split)); remember(); relayout(); return true; }
        dividerDrag = line; render(true); return true;
      }
    }
    const leaf = geo ? leafAt(geo, ax, ay) : splitLeafOf(selected);
    if (!leaf) return false;
    const own = leaf.pane === selected;
    // Right-click = the split menu. On the tab's own pane only while its program does not take the mouse itself (vim with its
    // mouse on keeps its right-click; shift+right-click still reaches the terminal's own menu). A remote tab has one too.
    // Right-click: the declared table decides — the els menu, or the pane program as before (vim with its mouse on keeps its
    // right-click; shift+right-click still reaches the terminal's own menu), or nothing of ours.
    if (!wheel && report.button === 2) {
      if (!layoutModes || modeAnswer(!own).rightClick !== 'menu') return false;
      pressConsumed = true; openSplitMenu(leaf.pane, report.x - 1, report.y - 1); return true;
    }
    if (own) { if (!wheel && splitFocus) { splitFocus = undefined; render(true); } return false; }   // the tab's own pane: the usual routing
    pressConsumed = !wheel;
    if (wheel) { splitPanes.scroll(leaf.pane, (report.button & 1) ? -3 : 3); return true; }
    if (report.button === 0 && rightFocus) { rightFocus = false; rightViews.current()?.blur?.(); }   // the side tab lets go of the keys
    if (report.button === 0 && splitFocus !== leaf.pane) { splitFocus = leaf.pane; render(true); }
    return true;
  };
  // ELS-POPUP-TERM: the popup terminal's attach stream, its renderer (the live screen) and its cursor.
  const popupTerm = createPopupTerm({
    attach: (pane, size, handlers) => deps.attach(pane, size, handlers),
    request: (request) => deps.request(request),
    render: () => { if (!finished) render(); },
    popupRows: () => popupRows,
    act: (one) => deps.overlays?.act?.(one),
    layerPane: (id) => (overlay.layers.find((one) => one.id === id)?.props as { pane?: string } | undefined)?.pane,
    create: async () => {
      const row = current();
      const input = withNewDefaults({ command: [], ws: POPUP_WS, title: 'popup' }, deps.env, row && !row.remote && row.cwd ? row.cwd : deps.cwd);
      const made = await deps.request({ op: 'new', ...input });
      if (made.exitCode !== 0) { note = made.message; return undefined; }
      const pane = (JSON.parse(made.message) as { pane?: unknown }).pane;
      await refresh(true);
      return typeof pane === 'string' ? pane : undefined;
    },
    note: (text) => { note = text; render(); },
  });
  /** ELN-INPUT-API §4: the side shell the selected tab pairs with — its own (`side-shell:<pane>`) for a local eln tab, the shared
   *  one otherwise. */
  /** A side shell row's own title (the list row carries a build badge after a space). */
  const shellTitle = (row: PaneRow): string => row.title.split(' ')[0] ?? '';
  const sideShellKey = (): string => { const row = current(); return row && !row.remote && paneKind(row.pane) === 'eln' ? `${SIDE_SHELL_TITLE}:${row.pane}` : SIDE_SHELL_TITLE; };
  // ELS-RIGHT-SIDETAB: the slot's views (shell · files …), each made on first show and kept with its own state.
  const liveSideShell = (): string | undefined => {
    const title = sideShellKey();
    return sideShellRows.find((row) => row.state !== 'exited' && shellTitle(row) === title)?.pane;
  };
  const rightViews = createRightViews(deps.rightViews ?? RIGHT_VIEWS, {
    changed: () => { if (!finished) render(true); },
    home: deps.env.HOME || deps.cwd,
    ...(deps.remoteFiles ? { remoteFiles: deps.remoteFiles } : {}),
    ...(deps.vault ? { vault: deps.vault } : {}),
    // PR2 (대표 12-02 10:2x «첨부하면 eln 으로 · 다른 cli 는 지원이 쉽지 않다»): only an eln tab takes the files — ELN-INPUT-API: all
    // of them in ONE request to its input API (chips · queued while the person types · an older eln gets «@path»); any other
    // tab gets one line, no path text.
    attach: (paths, source) => {
      const row = current();
      if (!row || row.remote || paneKind(row.pane) !== 'eln') { note = 'Attach works with eln tabs only'; return false; }
      const vault = source === 'obsidian' ? deps.vault?.()?.trim() : undefined;
      const absolute = paths.map((path) => path.startsWith('/') ? path : vault && !path.split('/').includes('..') ? join(vault, path) : '').filter(Boolean);
      if (absolute.length !== paths.length) { note = source === 'obsidian' ? 'Not attached: Obsidian vault not set' : 'Not attached: not a file path'; return true; }
      void (async () => {
        const answer = await deps.request({ op: 'eln-input', action: 'attach', paths: absolute, pane: row.pane, source } as ElsRequest);
        let body: { ok?: boolean; queued?: boolean; message?: string };
        try { body = JSON.parse(answer.message) as typeof body; } catch { body = { ok: false, message: answer.message.slice(0, 120) || 'no answer' }; }
        if (finished) return;
        const files = `${absolute.length} file${absolute.length === 1 ? '' : 's'}`;
        note = !body.ok ? `Not attached: ${body.message ?? 'no answer'}`.slice(0, 160) : body.queued ? `Queued ${files} for ${tabName(row.title)} — waiting while you type` : `Attached ${files} to ${tabName(row.title)}`;
        render();
      })();
      return true;
    },
    shell: {
      attach: (pane, size, handlers) => deps.attach(pane, size, handlers),
      // ELN-INPUT-API §4 (대표 12-02 17:1x «활성 탭과 짝»): an eln tab has its own shell (`side-shell:<pane>`), made by the server in
      // the tab's folder; any other tab shares one shell. Switching tabs switches the shell shown — each keeps running.
      key: () => sideShellKey(),
      livePane: liveSideShell,
      // PR2: the shown shell's mission from the last listing (no new request).
      mission: () => {
        const title = sideShellKey();
        const pane = sideShellRows.find((row) => row.state !== 'exited' && shellTitle(row) === title)?.pane;
        const summary = pane && Object.hasOwn(sideMissions, pane) ? sideMissions[pane] : undefined;
        return summary && typeof summary.goal === 'string' ? missionLine(summary) : undefined;
      },
      create: async (cwd) => {
        const row = current();
        if (row && sideShellKey() !== SIDE_SHELL_TITLE) {
          const made = await deps.request({ op: 'side-shell', action: 'ensure', pane: row.pane } as ElsRequest);
          let body: { ok?: boolean; pane?: unknown; message?: string };
          try { body = JSON.parse(made.message) as typeof body; } catch { body = { ok: false, message: made.message }; }
          if (!body.ok || typeof body.pane !== 'string') { note = `Side shell: ${body.message ?? 'could not start'}`.slice(0, 160); return undefined; }
          await refresh(true);
          return body.pane;
        }
        const made = await deps.request({ op: 'new', ...withNewDefaults({ command: [], ws: SIDE_SHELL_WS, title: SIDE_SHELL_TITLE }, deps.env, cwd) });
        if (made.exitCode !== 0) { note = made.message; return undefined; }
        try { const pane = (JSON.parse(made.message) as { pane?: unknown }).pane; return typeof pane === 'string' ? pane : undefined; } catch { return undefined; }
      },
    },
  }, resume?.right?.view ?? deps.rightView);
  /** The PTY sizes follow the slot: the tab's pane (and a remote tab's holder) get the room left. */
  const relayout = (): void => { const size = paneSize(); attached?.resize(size.cols, size.rows); pushRemoteSize(); render(); };
  const rightVisible = (): boolean => rightOpen && rightLayout(deps.size().cols).width > 0;
  /** Show (and give the keys to) the slot, optionally on a given view; a terminal too narrow says why and changes nothing. */
  const showRight = (view?: string): void => {
    if (!rightPolicy) { note = `Side panel off — ${rightPolicyError}`.slice(0, 160); render(); return; }
    if (view && view !== rightViews.currentId()) { rightViews.current()?.park?.(); rightViews.pick(view); }
    const was = rightOpen;
    rightOpen = true;
    if (rightLayout(deps.size().cols).forced) { rightOpen = was; if (was) { render(); return; } const left = sidebarWidthFor(deps.size().cols, sidebarOpen); note = `Side panel needs ${rightNeedsCols(left ? left + 1 : 0, NARROW_BELOW_COLS, rightPolicy)} columns — widen the terminal`; render(); return; }
    rightFocus = true; rightWhere = ''; splitFocus = undefined;
    rightViews.current()?.focus?.();
    log('els.side-tab', { action: 'open', view: rightViews.currentId(), wasOpen: was });
    relayout();
  };
  const hideRight = (): void => { log('els.side-tab', { action: 'close', view: rightViews.currentId() }); rightOpen = false; rightFocus = false; rightDrag = false; rightViews.current()?.blur?.(); rightViews.current()?.park?.(); relayout(); };
  const resizeRight = (delta: number): void => {
    if (!rightVisible() || !rightPolicy) { note = 'Side panel is not shown — ctrl+b e'; render(); return; }
    rightWant = resizedWant(rightLayout(deps.size().cols).width, delta, rightPolicy);
    rightRepeatUntil = Date.now() + rightPolicy.repeatMs;
    relayout();
  };
  /**
   * ELS-SIDE-SHELL-PTY-LOOP (대표 12-02): ctrl+b y / Y — the side shell's selection (a drag in the panel), else its last command
   * block (ctrl+b y) or its whole screen with scrollback (ctrl+b Y) becomes one markdown file (server op side-shell capture)
   * attached to the selected eln tab's input line through the eln-attach door — never Enter. Works with the panel collapsed
   * (the shell keeps running). Any other tab gets one line and nothing is pasted (a remote tab too: a file here cannot reach it).
   */
  const attachSideShell = (what: 'last' | 'screen'): void => {
    const row = current();
    if (!row || row.remote || paneKind(row.pane) !== 'eln') { note = 'Attach works with eln tabs only'; render(); return; }
    const shell = rightViews.peek('shell');
    const selected = what === 'last' ? shell?.selection?.() : undefined;
    if (!selected && !sideShellRows.some((one) => one.state !== 'exited' && (shellTitle(one) === `${SIDE_SHELL_TITLE}:${row.pane}` || shellTitle(one) === SIDE_SHELL_TITLE))) { note = 'Side shell is not running — ctrl+b T starts it'; render(); return; }
    const label = selected ? 'the shell selection' : what === 'screen' ? 'the shell screen' : 'the last shell output';
    void (async () => {
      const answer = await deps.request({ op: 'side-shell', action: 'capture', what: selected ? 'selection' : what, ...(selected ? { text: selected } : {}), attach: true, pane: row.pane } as ElsRequest);
      let body: { ok?: boolean; message?: string; attached?: { ok?: boolean; message?: string } };
      try { body = JSON.parse(answer.message) as typeof body; } catch { body = { ok: false, message: answer.message.replace(/[\u0000-\u001f]/g, ' ').slice(0, 120) || 'no answer' }; }
      if (finished) return;
      if (body.ok && body.attached?.ok) { note = `Attached ${label} to ${tabName(row.title)}`; if (selected) shell?.clearSelection?.(); }
      else note = `Not attached: ${(body.attached && body.attached.ok === false ? body.attached.message : body.message) ?? 'no answer'}`.slice(0, 160);
      render();
    })();
  };
  /**
   * ELS-SIDE-SHELL-PTY-LOOP PR2 (대표 «els 토스트에서 y/n 으로 같은 승인 카드에 답»): ctrl+b v / d answer the side shell's held line —
   * the server writes the answer on the SAME card (surface tui) the Agents row and Telegram answer; the first answer wins.
   */
  const answerSideShellAsk = (approve: boolean): void => {
    const ask = pendingSideAsk();
    if (!ask) { note = 'No side shell approval is waiting'; render(); return; }
    void (async () => {
      const got = await deps.request({ op: 'side-ask', id: ask.id, approve } as ElsRequest);
      let body: { ok?: boolean; message?: string };
      try { body = JSON.parse(got.message) as typeof body; } catch { body = { ok: false, message: got.message.slice(0, 120) || 'no answer' }; }
      if (finished) return;
      sideAsks = sideAsks.filter((one) => one.id !== ask.id);
      note = body.ok ? `${approve ? 'Approved' : 'Rejected'}: ${sideAskTitle(ask)}`.slice(0, 160) : `Not answered: ${body.message ?? 'no answer'}`.slice(0, 160);
      render();
      void refresh();
    })();
  };
  /** The selected tab → the views that follow it (only while the slot is on screen: no read for a hidden view). */
  const syncRightWhere = (): void => {
    if (!rightVisible()) return;
    const row = current();
    const where = { dir: row?.cwd ?? (row ? '' : deps.cwd), host: row?.remote ?? '' };
    const key = `${row?.pane ?? ''}\u0000${where.host}\u0000${where.dir}`;
    if (key === rightWhere) return;
    rightWhere = key;
    rightViews.current()?.cwdChange?.(where);
  };
  /** One read for the focused slot: a PTY view gets the bytes as read; any other view one key at a time. */
  const rightKey = (bytes: string): void => {
    const view = rightViews.current();
    if (!view) return;
    const keys = view.id === 'shell' ? [bytes] : bytes.match(/\u001b\[[0-9;?<>]*[ -\/]*[@-~]|\u001bO[@-~]|[\s\S]/gu) ?? [];
    for (const key of keys) {
      const answer: RightAnswer = view.key(key);
      if (typeof answer === 'object') { void openFromElement(answer.open); continue; }
      if (answer === 'pass' && key === '\u001b') { rightFocus = false; view.blur?.(); }
    }
    render(view.id === 'shell');
  };
  const paintLayer = createLayerPainter({ ...(deps.overlays?.renderers ?? {}), term: (layer, size, focused) => popupTerm.render(layer, size, focused) }, deps.overlays?.paintKey);
  let tileWs = deps.tile?.ws;
  let tileGridSpec: TileGridSpec = deps.tile?.grid ?? 'auto';
  let stageLayoutSeq = 0;
  let tileFocus = 0;
  let tileTimer: unknown;
  let tileBusy = false;
  let tileArmed = false;
  const tileScreens = new Map<string, string>();
  const now = deps.now ?? Date.now;
  const activeIdleGrace = createActiveIdleGrace(now);
  // ELS-TILE-FPS-SOAK: adaptive FPS tuner + bounded screen retention for 12-pane burst stress.
  const tileFps = createTileFpsTuner(undefined, now);
  // ELS-TILE-REMOTE-LIVE: independent non-blocking per-pane remote tile poller (never blocks local tileBusy).
  const remoteTiles = createRemoteTilePoller({
    ...(deps.remote ? { read: deps.remote.read } : {}),
    now,
    ...(deps.tile?.remotePollIntervalMs !== undefined ? { pollIntervalMs: deps.tile.remotePollIntervalMs } : {}),
    ...(deps.tile?.remoteReadTimeoutMs !== undefined ? { readTimeoutMs: deps.tile.remoteReadTimeoutMs } : {}),
    maxScreenBytes: tileFps.policy.maxScreenBytes,
    maxScreenLines: tileFps.policy.maxScreenLines,
    onUpdate: () => { if (tileMode && !finished) renderTile(); },
  });
  const tileFirstSeen = new Map<string, number>();
  let stageFeed: StageFeed | undefined;
  let stageSpot: { pane: string; until: number; key: string } | undefined;
  let stageTick = 0;
  const voteSeen: number[] = [];
  // ELS-TILE-DEMO-QUICKWINS & ELS-TILE-ALL-MODE: 3-step scope (all ↔ spaces ↔ space), live filters (active · remote), page, stable slots.
  let tileLevel: TileScopeLevel = deps.tile?.spaces ? 'spaces' : deps.tile?.all ? 'all' : 'space';
  let tileActiveOnly = deps.tile?.active === true;
  let tileIncludeRemote = deps.tile?.remote !== false;
  let tilePage = 0;
  let tilePageAt: number | undefined;
  let tileSlots: (string | undefined)[] = [];
  let tileSlotKey = '';
  const tileStarted = now();
  const tileDoneAt = new Map<string, number>();
  const tileLastState = new Map<string, string>();                                 // the tick each vote (by index) first appeared
  let stageCfg: { readonly readFeed?: () => string | undefined } | undefined = deps.tile?.stage;
  let stageWatchKey: string | undefined;
  const stageView = (): Parameters<typeof drawTileFrame>[0]['stage'] => {
    if (!stageCfg) return undefined;
    const t = now();
    const panes = tileRows().map((row) => row.pane);
    for (const pane of panes) if (!tileFirstSeen.has(pane)) tileFirstSeen.set(pane, t);
    for (const pane of tileFirstSeen.keys()) if (!panes.includes(pane)) tileFirstSeen.delete(pane);
    const fresh = new Set([...tileFirstSeen].filter(([, at]) => t - at < 1_500).map(([pane]) => pane));
    const resolvePane = (ref: string | undefined): string | undefined => ref === undefined ? undefined
      : tileRows().find((row) => row.pane === ref || row.tabId === ref || row.title === ref || row.title.replace(/ \[[^\]]*\]$/, '') === ref)?.pane
        // GOAL-ORCHESTRATION-NL: «zoom risk» names a tab loosely — a unique case-insensitive title match.
        ?? (() => { const low = ref.toLowerCase(); const hits = ref.length >= 2 ? tileRows().filter((row) => row.title.toLowerCase().includes(low)) : []; return hits.length === 1 ? hits[0]!.pane : undefined; })();
    const verdict = resolvePane(stageFeed?.verdictPane);
    const spot = stageSpot && t < stageSpot.until ? resolvePane(stageSpot.pane) : undefined;
    const solo = verdict ?? spot;
    const votes = stageFeed?.votes?.length ?? 0;
    voteSeen.length = Math.min(voteSeen.length, votes);
    while (voteSeen.length < votes) voteSeen.push(stageTick);
    const lane = stageLane(stageFeed, stageTick, voteSeen.map((at) => stageTick - at), deps.size().cols);
    const tiles = tileInputs();
    const counters = stageFeed?.counters;
    const models = new Set(tiles.map((tile) => tile.model).filter(Boolean)).size;
    const header = stageHeader({ agents: counters?.agents ?? tiles.filter((tile) => !tile.hole).length, models: counters?.models ?? models,
      ...(counters?.toolCalls !== undefined ? { toolCalls: counters.toolCalls } : {}), ...(counters?.cited !== undefined ? { cited: counters.cited } : {}),
      elapsedMs: counters?.elapsedMs ?? t - tileStarted });
    for (const tile of tiles) {
      const before = tileLastState.get(tile.pane);
      if (before !== undefined && before !== 'done' && tile.state === 'done') tileDoneAt.set(tile.pane, t);
      tileLastState.set(tile.pane, tile.state);
    }
    const flashDone = new Set([...tileDoneAt].filter(([, at]) => t - at < 1_500).map(([pane]) => pane));
    const layout = tileLayout({ cols: deps.size().cols, rows: deps.size().rows, tiles, focus: 0, grid: tileGridSpec, page: tilePage, fold: true }, deps.size().rows - 3);
    const onPage = new Set(layout.visible.map((tile) => tile?.pane));
    const pageFlash = layout.pages > 1 && [...fresh].some((pane) => !onPage.has(pane));
    return { ribbon: stageRibbon(stageFeed), header, lane, fresh, flashDone, pageFlash, pulse: stageTick % 2 === 0, ...(solo ? { solo } : {}),
      ...(solo && stageFeed?.spotlightCaption ? { caption: stageFeed.spotlightCaption } : {}), ...(stageFeed?.receipt ? { receipt: stageFeed.receipt } : {}) };
  };
  // HND-ONE-SPACE: tiles group by the logical space (msb1's HND tiles sit in HND) — the pane address still names its host.
  const tileRows = (): PaneRow[] => filterTileRows(logicalSpaceRows(everyRow()), {
    level: tileLevel,
    ...(tileWs !== undefined ? { ws: tileWs } : {}),
    ...(current()?.wsId !== undefined ? { selectedWsId: current()!.wsId } : {}),
    filters: { activeOnly: tileActiveOnly, includeRemote: tileIncludeRemote },
  });
  const titleOf = (row: PaneRow): string => row.title.replace(/ \[[^\]]*\]$/, '') || row.pane;
  /** SPACES: the representative pane of each space (first working, else the first). */
  const spaceGroups = (): { wsId: string; name: string; rows: PaneRow[] }[] => {
    const groups = new Map<string, { wsId: string; name: string; rows: PaneRow[] }>();
    for (const row of tileRows()) { const g = groups.get(row.wsId) ?? { wsId: row.wsId, name: row.workspace, rows: [] }; g.rows.push(row); groups.set(row.wsId, g); }
    return [...groups.values()];
  };
  const repOf = (rows: readonly PaneRow[]): PaneRow | undefined => rows.find((row) => row.state === 'working' && !row.remote) ?? rows.find((row) => !row.remote) ?? rows.find((row) => row.state === 'working' && !row.stale) ?? rows[0];
  const lastLine = (screen: string | undefined): string | undefined => screen?.replace(/\u001b\[[0-9;:?]*[A-Za-z]/g, '').split('\n').map((line) => line.trim()).filter((line) => line && !line.startsWith('[screen')).at(-1);
  const tileInputs = (): TileInput[] => {
    if (tileLevel === 'spaces') return spaceGroups().map((g) => {
      const coordinator = g.rows.find((row) => row.role === 'coordinator' || row.spaceCoordinator);
      const rep = repOf(g.rows);
      const repScreen = rep ? (rep.remote ? remoteTiles.screen(rep.pane) : tileScreens.get(rep.pane)) : undefined;
      const line = lastLine(repScreen);
      return spaceTile({ id: g.wsId, name: g.name, ...(coordinator ? { coordinator: titleOf(coordinator) } : {}), panes: g.rows.map((row) => ({ title: titleOf(row), state: row.state })), ...(line ? { line } : {}) });
    });
    const rows = tileRows();
    const byPane = new Map(rows.map((row) => [row.pane, row]));
    const key = `${tileLevel}|${tileWs ?? ''}|${tileActiveOnly ? 1 : 0}|${tileIncludeRemote ? 1 : 0}`;
    if (key !== tileSlotKey) { tileSlots = []; tileSlotKey = key; }
    const { cols, rows: height } = deps.size();
    tileSlots = assignSlots(tileSlots, rows.map((row) => row.pane), (n) => { const g = tileGrid(Math.max(1, Math.min(MAX_TILES, n)), tileGridSpec, cols, height); return g.c * g.r; });
    return tileSlots.map((pane): TileInput => {
      const row = pane !== undefined ? byPane.get(pane) : undefined;
      if (!row) return { pane: `hole:${tileSlots.indexOf(pane)}`, title: '', state: 'idle', hole: true };
      const screen = row.remote ? remoteTiles.screen(row.pane) : tileScreens.get(row.pane);
      const offline = row.remote ? (row.stale === true || remoteTiles.isOffline(row.pane)) : false;
      const model = modelOf(row.title, row.seat, row.cwd, screen?.slice(0, 2_000));
      return { pane: row.pane, title: titleOf(row), state: row.state, ...(row.seat ? { tag: row.seat } : {}),
        ...(row.remote ? { remote: true } : {}), ...(offline ? { offline: true } : {}), ...(row.state === 'exited' ? { closed: true } : {}), ...(model ? { model } : {}),
        ...(tileLevel === 'all' ? { space: row.workspace } : {}), ...(screen !== undefined ? { screen } : {}) };
    });
  };
  const frameInput = (): TileFrameInput => {
    const { cols, rows: height } = deps.size();
    const tiles = tileInputs();
    const live = tiles.filter((tile) => !tile.hole).length;
    const label = tileLevel === 'all' ? 'ALL' : tileLevel === 'spaces' ? 'SPACES' : `TILE ${tileRows()[0]?.workspace ?? tileWs ?? ''}`;
    const filterTags = tileFilterTags({ activeOnly: tileActiveOnly, includeRemote: tileIncludeRemote });
    const filterSuffix = filterTags.length > 0 ? ` · ${filterTags.join(' · ')}` : '';
    const nav = tileLevel === 'spaces' ? 'Enter open space · Esc all' : `Enter zoom${tileLevel === 'space' ? ' · Esc spaces' : ''}`;
    const status = staleClient ? STALE_CLIENT_HINT : live === 0
      ? `${label}${filterSuffix} · ${tileWs && tileLevel === 'space' ? `no panes in «${tileWs}»` : 'no panes'} · a active · r remote · s scope · waiting · ctrl+b q quit`
      : `${label} · ${live} ${tileLevel === 'spaces' ? 'spaces' : 'panes'}${filterSuffix} · arrows/hjkl focus · ${nav} · a active · r remote · s scope · ctrl+b ? shortcuts · ctrl+b q quit${note ? ` · ${note}` : ''}`;
    const stage = stageView();
    return { cols, rows: height, tiles, focus: tileFocus, grid: tileGridSpec, status: `${popupWaitingHint()}${status}`, page: tilePage, fold: stageCfg !== undefined && tileLevel !== 'spaces', ...(stage ? { stage } : {}) };
  };
  const frameLayout = (view: TileFrameInput) => tileLayout(view, view.rows - [view.stage?.ribbon, view.stage?.header, view.stage?.lane, view.stage?.receipt].filter((x) => x !== undefined).length);
  const renderTile = (): void => {
    let view = frameInput();
    const layout = frameLayout(view);
    if (layout.page !== tilePage) { tilePage = layout.page; view = { ...view, page: tilePage }; }
    if (tileFocus >= layout.visible.length) { tileFocus = Math.max(0, layout.visible.length - 1); view = { ...view, focus: tileFocus }; }
    deps.write(drawTileFrame(view, layerBoxes(view.cols, view.rows)));
    reportLayout(view.cols, view.rows, { level: tileLevel, page: layout.page, pages: layout.pages, focus: tileFocus, visible: layout.visible.map((tile) => tile?.pane ?? null) });
  };
  const syncRemoteTiles = (): void => {
    if (!tileMode || finished) return;
    const shownPanes = tileLevel === 'spaces' ? new Set(spaceGroups().map((g) => repOf(g.rows)?.pane))
      : new Set(frameLayout(frameInput()).visible.map((tile) => tile?.pane));
    const visibleRemote = tileRows().filter((row) => shownPanes.has(row.pane) && Boolean(row.remote));
    // ELS-TILE-REMOTE-LIVE: fire-and-forget independent per-pane remote polling so remote timeouts never block local tiles.
    remoteTiles.sync(visibleRemote);
  };
  const pollTiles = async (force = false): Promise<void> => {
    if (!tileMode || finished) return;
    syncRemoteTiles();
    if (tileBusy) return;
    const pollAt = now();
    if (!force && !stageCfg && !tileFps.shouldPoll(pollAt)) {
      tileFps.recordSkip();
      return;
    }
    tileBusy = true;
    const pollStart = performance.now();
    let changedCount = 0;
    let totalWanted = 0;
    let rendered = false;
    try {
      let changed = false;
      const currentLayout = frameLayout(frameInput());
      const autoStep = nextAutoPageState({
        nowMs: now(),
        lastAdvanceMs: tilePageAt,
        autoPageMs: deps.tile?.autoPageMs,
        page: tilePage,
        pages: currentLayout.pages,
      });
      tilePageAt = autoStep.lastAdvanceMs;
      if (autoStep.advanced) {
        tilePage = autoStep.page;
        tileFocus = 0;
        changed = true;
      }
      const postLayout = autoStep.advanced ? frameLayout(frameInput()) : currentLayout;
      const shownSpaceIds = tileLevel === 'spaces' ? visibleSpaceIds(postLayout.visible) : undefined;
      const shownPanes = tileLevel === 'spaces'
        ? new Set(spaceGroups().filter((g) => shownSpaceIds!.has(g.wsId)).map((g) => repOf(g.rows)?.pane))
        : new Set(postLayout.visible.map((tile) => tile?.pane));
      const wanted = tileRows().filter((row) => shownPanes.has(row.pane) && !row.remote && row.state !== 'exited');
      syncRemoteTiles();
      totalWanted = wanted.length;
      const keep = new Set(wanted.map((row) => row.pane));
      for (const pane of tileScreens.keys()) if (!keep.has(pane)) tileScreens.delete(pane);   // flat memory: gone panes leave
      const { maxScreenBytes, maxScreenLines } = tileFps.policy;
      await Promise.all(wanted.map(async (row) => {
        try {
          const answer = await deps.request({ op: 'tile-frame', pane: row.pane });
          if (answer.exitCode === 0) {
            const bounded = boundTileScreen(answer.message, maxScreenBytes, maxScreenLines);
            if (tileScreens.get(row.pane) !== bounded) { tileScreens.set(row.pane, bounded); changed = true; changedCount++; }
          }
        } catch { /* a pane gone mid-read shows its last screen until the list drops it */ }
      }));
      if (stageCfg) {
        stageTick++;
        let text: string | undefined;
        try { text = stageCfg.readFeed?.(); } catch { text = undefined; }
        const feed = parseStageFeed(text);
        if (feed?.layout && feed.layout.seq !== stageLayoutSeq) {          // GOAL-ORCHESTRATION-NL: voice/text layout
          const l = feed.layout;
          if (stageLayoutSeq !== 0 || l.seq > 0) {
            if (l.grid) tileGridSpec = l.grid;
            if (l.level && l.level !== tileLevel) { tileLevel = l.level; tileFocus = 0; tilePage = 0; tileScreens.clear(); }
            if (l.active !== undefined && l.active !== tileActiveOnly) { tileActiveOnly = l.active; tileFocus = 0; tilePage = 0; tileScreens.clear(); }
            if (l.remote !== undefined && l.remote !== tileIncludeRemote) { tileIncludeRemote = l.remote; tileFocus = 0; tilePage = 0; tileScreens.clear(); }
            if (l.page !== undefined) {
              const pages = frameLayout(frameInput()).pages;
              tilePage = l.page === 'next' ? (tilePage + 1) % Math.max(1, pages) : l.page === 'prev' ? (tilePage + pages - 1) % Math.max(1, pages) : Math.min(l.page, Math.max(0, pages - 1));
            }
            if (l.zoom === '') stageSpot = undefined;
          }
          stageLayoutSeq = l.seq;
        }
        if (feed?.spotlightPane) {
          const key = `${feed.spotlightPane}|${feed.phase ?? ''}|${feed.spotlightMs ?? ''}`;
          if (stageSpot?.key !== key) stageSpot = { pane: feed.spotlightPane, until: now() + (feed.spotlightMs ?? 5_000), key };
        }
        stageFeed = feed;
        changed = true;                                         // the pulse and the feed repaint every tick (damage-only)
      }
      if (changed && tileMode && !finished) { renderTile(); rendered = true; }
    } finally {
      tileFps.recordPoll({ durationMs: performance.now() - pollStart, changedPanes: changedCount, totalPanes: totalWanted, rendered, nowMs: pollAt });
      tileBusy = false;
    }
  };
  const enterTile = (): void => {
    if (finished) return;
    tileMode = true;
    tileArmed = false;
    tileFps.reset(now());
    const at = tileRows().findIndex((row) => row.pane === selected);
    if (at >= 0) tileFocus = at;
    generation++; attached?.detach(); attached = undefined;   // no pane is attached while the grid shows
    if (tileTimer === undefined) tileTimer = deps.setInterval(() => { void pollTiles(); }, stageCfg ? TILE_REFRESH_MS / 2 : TILE_REFRESH_MS);
    renderTile();
    void pollTiles();
  };
  const zoomTile = (): void => {
    const picked = frameLayout(frameInput()).visible[tileFocus];
    if (tileLevel === 'spaces') {                                 // drill into that space's tab tiles
      const wsId = picked?.pane.replace(/^space:/, '');
      if (!wsId) return;
      tileLevel = 'space'; tileWs = wsId; tileFocus = 0; tilePage = 0; tileScreens.clear(); note = ''; renderTile(); void pollTiles(); return;
    }
    const row = tileRows().find((r) => r.pane === picked?.pane);
    if (!row || row.state === 'exited') { note = row ? 'pane closed' : ''; renderTile(); return; }
    tileMode = false;
    if (tileTimer !== undefined) { deps.clearInterval(tileTimer); tileTimer = undefined; }
    tileScreens.clear();
    remoteTiles.clear();
    tileWs = row.workspace;
    note = 'ctrl+b t back to tile';
    if (row.pane === selected) { selected = undefined; }
    select(row.pane);
  };
  const tileKey = (keys: string): void => {
    let text = keys;
    if (!tileArmed) {                                              // ELS-ZAXIS S2: a focused layer over the grid takes keys first
      // ELS-SHORTCUTS-POPUP: ctrl+b is never a layer's key — the prefix stays the grid's, as it is over a tab (the key
      // router arms it before any layer), so ctrl+b ? / q / ` work while a popup over the grid has the keys.
      const at = text.indexOf('\u0002');
      const head = at < 0 ? text : text.slice(0, at);
      const rest = head ? overlayKey(head) : undefined;
      if (rest !== undefined) { text = rest + (at < 0 ? '' : text.slice(at)); if (!text) return; }
    }
    let rest = text;
    while (rest) {
      if (tileArmed) {
        tileArmed = false;
        const char = rest[0]!; rest = rest.slice(1);
        const action = Object.hasOwn(AFTER_PREFIX, char) ? AFTER_PREFIX[char] : undefined;   // the one key table (key-bindings.ts)
        if (action && termAction(action)) { /* ELS-POPUP-TERM over the grid: q/Esc hide · x close · m to a tab (joins this grid) */ }
        else if (action === 'popup-term') toggleTerm();
        else if (action === 'detach') { finish(0, ''); return; }
        else if (action === 'files') openFiles();                 // ELS-FILES: over the grid too
        else if (action === 'help') toggleShortcuts();             // ELS-SHORTCUTS-POPUP: over the grid too
        // t (already tiled) and every other prefix key: nothing
        if (rest) tileKey(rest);                                  // what follows goes through the layer route again
        return;
      }
      // ELS-SHORTCUTS-POPUP: the grid's keys are rows of the one key table (key-bindings.ts · tileActionOf).
      const arrow = /^\u001b(?:\[|O)[ABCD]/.exec(rest)?.[0];
      const key = arrow ?? rest[0]!;
      rest = rest.slice(key.length);
      if (key === '\u0002') { tileArmed = true; continue; }
      const action = tileActionOf(key);
      const dir = action === 'tile-left' ? 'left' : action === 'tile-down' ? 'down' : action === 'tile-up' ? 'up' : action === 'tile-right' ? 'right' : undefined;
      if (dir) {
        const layout = frameLayout(frameInput());
        tileFocus = moveFocus(tileFocus, dir, layout.visible.length, layout.c);
        note = ''; renderTile(); continue;
      }
      if (action === 'tile-zoom') { zoomTile(); return; }
      if (action === 'tile-page-prev' || action === 'tile-page-next') {   // ① pages
        const pages = frameLayout(frameInput()).pages;
        tilePage = stepPage(tilePage, pages, action === 'tile-page-next' ? 'next' : 'prev'); tileFocus = 0; tilePageAt = now(); note = ''; renderTile(); void pollTiles(); continue;
      }
      if (action === 'tile-level-up' && (rest === '' || !/^[\[O]/.test(rest))) {   // a lone Esc: up one level (space → spaces → all)
        if (tileLevel === 'all') continue;
        const fromSpaceWs = tileLevel === 'space' ? (tileRows()[0]?.wsId ?? tileWs) : undefined;
        tileLevel = tileLevel === 'space' ? 'spaces' : 'all';
        tileScreens.clear();
        if (tileLevel === 'spaces' && fromSpaceWs) {
          const layout = frameLayout(frameInput());
          const restored = spaceFocusForWorkspace(spaceGroups(), fromSpaceWs, layout.c * layout.r);
          tilePage = restored.page;
          tileFocus = restored.focus;
        } else {
          tileFocus = 0;
          tilePage = 0;
        }
        note = ''; renderTile(); void pollTiles(); continue;
      }
      if (action === 'tile-filter-active') {
        tileActiveOnly = !tileActiveOnly;
        tileFocus = 0; tilePage = 0; tileScreens.clear();
        note = tileActiveOnly ? 'filter: active only' : 'filter: all states';
        renderTile(); void pollTiles(); continue;
      }
      if (action === 'tile-filter-remote') {
        tileIncludeRemote = !tileIncludeRemote;
        tileFocus = 0; tilePage = 0; tileScreens.clear();
        note = tileIncludeRemote ? 'remote 🌐 on' : 'remote 🌐 off';
        renderTile(); void pollTiles(); continue;
      }
      if (action === 'tile-scope-cycle') {
        const picked = frameLayout(frameInput()).visible[tileFocus];
        const nextLevel = tileScopeCycle(tileLevel);
        if (nextLevel === 'space') {
          if (tileLevel === 'spaces' && picked?.pane.startsWith('space:')) {
            tileWs = picked.pane.replace(/^space:/, '');
          } else if (tileLevel === 'all' && picked) {
            const focusedRow = tileRows().find((r) => r.pane === picked.pane);
            if (focusedRow) tileWs = focusedRow.wsId;
          }
        }
        tileLevel = nextLevel; tileFocus = 0; tilePage = 0; tileScreens.clear(); note = ''; renderTile(); void pollTiles(); continue;
      }
      if (key === '\u001b') { rest = rest.replace(/^[\[O][0-9;<>?]*[@-~]?/, ''); continue; }   // other escapes (mouse…) dropped
      // Every other key: tile mode is read-only.
    }
  };

  // ELS-ZAXIS S2: the workspace whose pin:'space' layers show — the tile grid's space, else the selected tab's (or empty space's).
  const overlayWs = (): string | undefined => tileMode ? tileRows()[0]?.wsId : current()?.wsId ?? selectedEmpty;
  /** Recalling Obsidian opens or raises it in this workspace. */
  const toggleObsidian = (): void => {
    const ws = overlayWs();
    void deps.request({ op: 'overlay', action: 'open', kind: 'obsidian', props: {}, ...(ws ? { ws } : {}) }).catch(() => undefined);
  };
  /** ELS-SHORTCUTS-POPUP (대표 11-28): ctrl+b ? toggles the shortcuts popup of this view's workspace — close the one shown here,
   *  else open one (one per workspace) that puts the keys of where you are first (tile grid · popup terminal · a popup). */
  const shortcutsContext = (): ShortcutContext => tileMode ? 'tile' : termFocused() ? 'popup-term' : overlayFocused() ? 'overlay' : 'normal';
  const toggleShortcuts = (): void => {
    const ws = overlayWs();
    const shown = visibleLayers(overlay, ws).filter((layer) => layer.kind === 'shortcuts').at(-1);
    if (shown) { overlay = closeLayer(overlay, shown.id); deps.overlays?.act?.({ action: 'close', id: shown.id }); render(); return; }
    const key = ws ? `ws-${ws.replace(/[^A-Za-z0-9._-]/g, '_')}`.slice(0, 64) : 'default';
    void deps.request({ op: 'overlay', action: 'open', kind: 'shortcuts', key, props: { context: shortcutsContext(), scroll: 0 }, ...(ws ? { ws } : {}) }).then((answer) => {
      if (answer.exitCode !== 0 && !finished) { note = answer.message; render(); }
    }, () => { if (!finished) { note = 'Shortcuts did not open (els server unreachable)'; render(); } });
  };
  const visibleTerm = (): OverlayLayer | undefined => {
    const top = focusTop(overlay, overlayWs());
    if (top.kind === 'layer' && top.layer.kind === 'term') return top.layer;
    return overlay.layers.filter(layer => layer.kind === 'term' && layer.id !== deferredPopup?.target && shownIn(layer, overlayWs())).at(-1);
  };
  const popupPaintStack = (): OverlayStack => {
    const term = visibleTerm();
    return { ...overlay, layers: overlay.layers.filter(layer => layer.kind !== 'term' || layer.id === term?.id),
      focus: baseFocus ? overlay.focus.slice(0, 1) : overlay.focus };
  };
  const termLayer = (cols: number, height: number) => {
    const layer = visibleTerm();
    return layer ? { layer, box: resolveLayerRect(layer, { cols, rows: height - 1 }) } : undefined;
  };
  const layerBoxes = (cols: number, height: number) => {
    const shownTerm = termLayer(cols, height);
    popupTerm.sync(shownTerm?.layer, shownTerm?.box);
    const pane = (shownTerm?.layer.props as { pane?: string } | undefined)?.pane;
    const deliverHeld = pane !== undefined && pane === pendingPopupKeysFor && popupTerm.pane() === pane && termFocused();
    if (pendingPopupKeysFor && (pane !== pendingPopupKeysFor || popupTerm.pane() === pane)) {
      const bytes = pendingPopupKeys.drain();
      pendingPopupKeysFor = undefined;
      if (deliverHeld && bytes) popupTerm.input(bytes);
    }
    if (shownTerm && !pane) popupTerm.materialize(shownTerm.layer);
    // A new PTY frame must repaint the term box. These props stay in this view.
    const stack = popupPaintStack();
    const props = shownTerm?.layer.props as { cliFocus?: { generation: number; awaitingEnter: boolean } } | undefined;
    const cliFocus = props?.cliFocus;
    const painted = shownTerm ? updateLayer(stack, shownTerm.layer.id, { props: {
      ...props, ...(cliFocus && submittedPopupFocus.get(shownTerm.layer.id) === cliFocus.generation
        ? { cliFocus: { ...cliFocus, awaitingEnter: false } } : {}), frame: popupTerm.frameSeq(),
      inputHolder: popupRows.find(row => row.pane === pane)?.inputHolder,
    } }) : stack;
    return composeLayers(painted, { cols, rows: height - 1 }, overlayWs(), paintLayer);
  };
  /** ELS-POPUP-TERM: is the popup terminal the focus owner? (then keys, Esc and ctrl-c go to its PTY) */
  const termFocused = (): boolean => { if (baseFocus || !overlay.layers.length) return false; const top = focusTop(overlay, overlayWs()); return top.kind === 'layer' && top.layer.kind === 'term'; };
  /** Where the terminal cursor goes: the PTY cursor inside the focused term box, else undefined. */
  const termCursor = (cols: number, height: number): { x: number; y: number } | undefined => {
    if (!termFocused()) return undefined;
    const shown = termLayer(cols, height);
    const at = popupTerm.cursor();
    return shown && at ? { x: shown.box.x + at.x, y: shown.box.y + at.y } : undefined;
  };
  const cursorProps = (cols: number, height: number) => {
    const at = termCursor(cols, height);
    if (at) return { cursorAt: at };
    if (overlayFocused()) return { hideCursor: true };
    const split = splitCursor();                                  // ELS-RIGHTCLICK-SPLIT: the menu · a focused split-off pane
    if (split) return split;
    // ELS-RIGHT-SIDETAB: the focused slot owns the cursor (the shell's own, or none) — the tab's is not shown.
    if (rightFocus && rightShown > 0) { const own = rightViews.current()?.cursor?.(); return own ? { cursorAt: { x: cols - rightShown + own.x, y: own.y } } : { hideCursor: true }; }
    return {};
  };
  /** ELS-RIGHT-SIDETAB: the slot's box for this paint (undefined = not on screen). */
  const rightBox = (cols: number, height: number): { width: number; lines: readonly string[]; focused: boolean } | undefined => {
    const width = rightLayout(cols).width;
    rightShown = width;
    if (!width) return undefined;
    const view = rightViews.current();
    return { width, focused: rightFocus, lines: view ? view.render({ w: width, h: height - 1 }, rightFocus) : [] };
  };
  /** ctrl+b ` : show the popup terminal (reuse the live one, else a new shell) or hide it (the process keeps running). */
  const toggleTerm = (): void => {
    const shown = visibleTerm();
    if (shown) { hideTerm(); return; }
    const live = popupRows.find((row) => row.state !== 'exited');
    const ws = overlayWs();
    void deps.request({ op: 'overlay', action: 'open', kind: 'term', props: live ? { pane: live.pane } : {}, ...(ws ? { ws } : {}) }).then((answer) => {
      if (answer.exitCode !== 0 && !finished) { note = answer.message; render(); }
    }, () => undefined);
  };
  const closePopupLocally = (id: string): void => {
    if (id === deferredPopup?.owner) {
      baseFocus = true;
      setDeferredPopup(undefined);
    }
    overlay = closeLayer(overlay, id);
    deps.overlays?.act?.({ action: 'close', id });
  };
  const hideTerm = (): void => {
    const layer = visibleTerm();
    if (!layer) return;
    closePopupLocally(layer.id);
    note = 'Terminal hidden — ctrl+b ` brings it back'; render();
  };
  /** ctrl+b x on the popup terminal: close it — the server kills that pane's process (exact pid, through its holder). */
  const killTerm = (): void => {
    const layer = visibleTerm();
    const pane = (layer?.props as { pane?: string } | undefined)?.pane;
    if (layer) { closePopupLocally(layer.id); }
    // Only that pane — never the els-popup workspace (another `els term` may be running there).
    if (pane && popupRows.some((row) => row.pane === pane)) {
      void deps.request({ op: 'close', pane, confirmed: true }).then(async (answer) => {
        note = answer.exitCode === 0 ? 'Terminal closed' : `Terminal not closed: ${answer.message}`;
        return refresh();
      }, () => { note = 'Terminal close outcome unknown'; render(); });
    }
    note = 'Closing the terminal…'; render();
  };
  /** ctrl+b m on the popup terminal: move it into this space as an ordinary tab (z > 0 → z = 0). */
  const dockTerm = (): void => {
    const layer = visibleTerm();
    const row = popupRows.find((one) => one.pane === (layer?.props as { pane?: string } | undefined)?.pane);
    const target = tileMode ? tileRows().find((one) => !one.remote)?.wsId : current() && !current()!.remote ? current()!.wsId : undefined;
    if (!layer || !row?.tabId || !target) { note = 'Nothing to move'; render(); return; }
    closePopupLocally(layer.id);
    void deps.request({ op: 'move-tab', tab: row.tabId, ws: target }).then(async (answer) => {
      note = answer.exitCode === 0 ? 'Terminal moved to a tab' : answer.message;
      await refresh();
      if (answer.exitCode !== 0) { render(); return; }
      if (!tileMode) { select(row.pane); return; }
      const at = frameLayout(frameInput()).visible.findIndex((one) => one?.pane === row.pane);   // over the grid: focus its tile
      if (at >= 0) tileFocus = at;
      renderTile();
    }, () => undefined);
  };
  /** The prefix actions the popup terminal takes while it has focus (true = handled). */
  const termAction = (action: KeyAction): boolean => {
    if (!termFocused()) return false;
    if (action === 'detach' || action === 'escape') { hideTerm(); return true; }   // ctrl+b q · ctrl+b Esc
    if (action === 'close') { killTerm(); return true; }
    if (action === 'move-tab') { dockTerm(); return true; }
    return false;
  };
  // A focused layer reads a lone Esc as «close me»: paste detection would hold it back as a possible paste start.
  const overlayFocused = (): boolean => !baseFocus && overlay.layers.length > 0 && focusTop(overlay, overlayWs()).kind === 'layer';
  /** ELS-SIDECHAT-EDGE A2: ctrl+b Tab — the keys go round the visible focusable layers top-down (by z), then the pane under
   *  them (this view only), then the top again. Focus never moves a layer in z (no raise); toasts (focus:'none') are skipped. */
  const cycleFocus = (): void => {
    const ring = [...visibleLayers(overlay, overlayWs()).filter((layer) => layer.focus !== 'none')].reverse();
    if (!ring.length && rightVisible()) { rightFocus = !rightFocus; if (rightFocus) rightViews.current()?.focus?.(); else rightViews.current()?.blur?.(); render(); return; }   // ELS-RIGHT-SIDETAB
    if (!ring.length) { note = 'ctrl+b Tab: no layer to focus'; render(); return; }
    const top = focusTop(overlay, overlayWs());
    const slots = ring.some((layer) => layer.blocking) ? ring.length : ring.length + 1;   // a blocking layer keeps the keys: no pane slot
    const at = baseFocus || top.kind !== 'layer' ? slots - 1 : ring.findIndex((layer) => layer.id === top.layer.id);
    const next = ring[(at + 1) % slots];
    setDeferredPopup(undefined);
    popupTyping = undefined;
    if (!next) { baseFocus = true; note = 'keys → pane · ctrl+b Tab back to the layers'; render(); return; }
    baseFocus = false;
    note = '';
    overlay = focusLayer(overlay, next.id);
    deps.overlays?.act?.({ action: 'focus', id: next.id });
    render();
  };
  /** A key for the focused overlay layer: true = it took the key (nothing else sees it). Esc closes the layer (server act). */
  /** Keys for the focused overlay layer, one key at a time (a terminal read can carry «jjj» or «k\r» in one chunk). Returns
   *  undefined when no layer has focus (the normal path), else the bytes the layer passed down (''= it took them all).
   *  Esc closes the layer (server act). An update is applied to the local copy at once, so the next key in the same chunk
   *  (and the next frame) sees it; the server's push then confirms it. */
  const overlayKey = (bytes: string): string | undefined => {
    if (!overlay.layers.length || baseFocus) return undefined;
    const top = focusTop(overlay, overlayWs());
    if (top.kind !== 'layer') return undefined;
    if (top.layer.kind === 'term') {
      popupTyping = { id: top.layer.id, at: now() };
      const props = top.layer.props as { pane?: string; cliFocus?: { generation: number; awaitingEnter: boolean } } | undefined;
      const pane = props?.pane;
      if (pane && popupTerm.pane() !== pane) {
        if (pendingPopupKeysFor !== pane) pendingPopupKeys.drain();
        pendingPopupKeysFor = pane;
        pendingPopupKeys.push(bytes);
      } else popupTerm.input(bytes);
      if (props?.cliFocus?.awaitingEnter && /[\r\n]/.test(bytes)) {
        submittedPopupFocus.set(top.layer.id, props.cliFocus.generation);
        render();
      }
      return '';
    }
    let layer = top.layer;
    let passed = '';
    let changed = false;
    for (const key of bytes.match(/\u001b\[[0-9;?<>]*[ -\/]*[@-~]|\u001bO[@-~]|[\s\S]/gu) ?? []) {
      if (key === '\u0014') { followTab(deps.overlays?.act?.({ action: 'frame', id: layer.id, frame: 'next' })); return passed; }   // ELS-ELEMENT-HOST ctrl+t: popup → tile → tab
      const handled = deps.overlays?.keys?.[layer.kind]?.(layer, key) ?? 'pass';
      if (typeof handled === 'object' && 'open' in handled) {        // ELS-FILES: the element asks to open something elsewhere
        closePopupLocally(layer.id); render();
        void openFromElement(handled.open);
        return passed;
      }
      // Esc closes the layer — unless the element uses it itself (an `update`: e.g. leaving the Obsidian search line) or the
      // layer holds Esc (ELS-TAKEOUT: props.holdEsc, server-set — a chooser/confirm row cancels instead).
      if (key === '\u001b' && typeof handled !== 'object' && (layer.props as { holdEsc?: unknown } | undefined)?.holdEsc !== true) { closePopupLocally(layer.id); render(); return passed; }
      if (handled !== 'pass' || layer.focus === 'owns' || layer.blocking) popupTyping = { id: layer.id, at: now() };
      if (typeof handled === 'object') {
        // Optimistic first, then the act: a server that answers at once (its push lands inside the act) wins over the
        // local guess instead of being overwritten by it.
        const props = { ...(layer.props && typeof layer.props === 'object' ? layer.props as object : {}), ...(handled.update && typeof handled.update === 'object' ? handled.update as object : {}) };
        if (!('note' in (handled.update as object))) delete (props as { note?: unknown }).note;
        layer = { ...layer, props };
        overlay = updateLayer(overlay, layer.id, { props });
        changed = true;
        deps.overlays?.act?.({ action: 'update', id: layer.id, props: handled.update });
        layer = overlay.layers.find((one) => one.id === layer.id) ?? layer;
      // A focused `owns` layer keeps every key it does not use (ctrl-c, arrows, a paste, Korean IME text never reach the pane
      // under it; ctrl+b actions are routed before this). Only a `participates` layer hands unused keys down; a blocking
      // layer always keeps them.
      } else if (handled === 'pass' && layer.focus === 'participates' && !layer.blocking) passed += key;
    }
    if (changed) render();
    return passed;
  };
  /** ELS-ELEMENT-HOST-FU ①: the viewer that pressed ctrl+t follows its element into the new tab (other viewers stay). */
  const followTab = (answer: unknown): void => {
    void Promise.resolve(answer).then(async (reply) => {
      const result = reply as { exitCode?: unknown; message?: unknown } | undefined;
      if (!result || result.exitCode !== 0 || typeof result.message !== 'string') return;
      let pane: unknown;
      try { pane = (JSON.parse(result.message) as { frame?: unknown; pane?: unknown }).frame === 'tab' ? (JSON.parse(result.message) as { pane?: unknown }).pane : undefined; } catch { return; }
      if (typeof pane !== 'string' || finished) return;
      await refresh();
      if (finished || !everyRow().some((row) => row.pane === pane)) return;
      if (tileMode) { tileMode = false; if (tileTimer !== undefined) { deps.clearInterval(tileTimer); tileTimer = undefined; } tileScreens.clear(); }
      select(pane);
    }).catch(() => undefined);
  };
  // ELS-POPUP-MOVE/RESIZE (대표 11-26 B2): ctrl+b r on a focused layer = a mode where ←↑↓→ / hjkl move it one cell,
  // ⇧+arrows / HJKL resize it (bottom-right corner), Enter · Esc · r end the mode. Every step is one server act.
  let layerMoving: string | undefined;
  const LAYER_MOVE_NOTE = 'Move: ←↑↓→/hjkl move · ⇧←↑↓→/HJKL resize · Enter done';
  const startLayerMove = (): void => {
    const top = overlay.layers.length ? focusTop(overlay, overlayWs()) : undefined;
    if (top?.kind !== 'layer') { note = 'ctrl+b r: no focused popup to move'; render(); return; }
    layerMoving = top.layer.id; note = LAYER_MOVE_NOTE; render();
  };
  const layerMoveKeys = (bytes: string): void => {
    const id = layerMoving;
    if (!id || !overlay.layers.some((one) => one.id === id)) { layerMoving = undefined; note = ''; render(); return; }
    const delta = { move: { dx: 0, dy: 0 }, resize: { dx: 0, dy: 0 } };
    let done = false;
    for (const key of bytes.match(/\u001b\[1;2[ABCD]|\u001b\[[ABCD]|\u001bO[ABCD]|[\s\S]/gu) ?? []) {
      const arrow = /([ABCD])$/.exec(key)?.[1];
      const shifted = key.startsWith('\u001b[1;2');
      const dir = arrow && key.length > 1 ? arrow : ({ k: 'A', j: 'B', l: 'C', h: 'D', K: 'A', J: 'B', L: 'C', H: 'D' } as Record<string, string>)[key];
      if (dir) {
        const into = shifted || /^[HJKL]$/.test(key) ? delta.resize : delta.move;
        if (dir === 'A') into.dy--; else if (dir === 'B') into.dy++; else if (dir === 'C') into.dx++; else into.dx--;
      } else if (key === '\r' || key === '\n' || key === '\u001b' || key === 'r' || key === 'q') done = true;
    }
    if (delta.move.dx || delta.move.dy) deps.overlays?.act?.({ action: 'move', id, ...delta.move, view: layerView() });
    if (delta.resize.dx || delta.resize.dy) deps.overlays?.act?.({ action: 'resize', id, ...delta.resize, view: layerView() });
    if (done) { layerMoving = undefined; note = ''; render(); }
  };
  /** ELS-FILES: ctrl+b f — the file browser over the panes, rooted at the focused pane's cwd. */
  const openFiles = (): void => {
    const row = current();
    const dir = row && !row.remote && row.cwd ? row.cwd : deps.cwd;
    const ws = overlayWs();
    void deps.request({ op: 'overlay', action: 'open', kind: 'files', props: { dir }, ...(ws ? { ws } : {}) }).then((answer) => {
      if (answer.exitCode !== 0 && !finished) { note = answer.message; render(); }
    }, () => undefined);
  };
  /** ELS-FILES: what an element's `open` ask does — a pager/editor tab (argv, no shell), the same as a tile, the sidechat
   *  with the file as context, or the path typed into the pane under the popup (never sent: the person presses Enter). */
  const openFromElement = async (open: FilesOpen): Promise<void> => {
    if (finished) return;
    const row = current();
    if (open.how === 'sidechat') { const ws = overlayWs(); await deps.request({ op: 'overlay', action: 'open', kind: 'sidechat', props: { input: '', ...(open.context ? { edit: { kind: 'type', text: open.context } } : {}) }, ...(ws ? { ws } : {}) }).catch(() => undefined); return; }
    if (open.how === 'attach') {
      if (!row || row.remote || !attached) { note = 'No local pane to attach the file to'; render(); return; }
      // ELS-FILES-SSH: a remote file goes in as a «host:path» reference (nothing is downloaded behind the person's back).
      const full = open.host ? `${open.host}:${open.path}` : open.path;
      const ref = /\s/.test(full) ? `"${full.replace(/(["\\$`])/g, '\\$1')}"` : full;
      attached.input(`\u001b[200~${ref} \u001b[201~`);
      note = `${open.title} → ${tabName(row.title)} input (Enter to send)`; render(); return;
    }
    const ws = row && !row.remote ? row.workspace : undefined;
    const made = await create(ws, { command: openCommand(open, deps.env), title: open.title });
    if (made === true && open.how === 'tile' && !tileMode) enterTile();
  };
  const reportLayout = (cols: number, rows: number, tiles: ClientLayout['tiles'] = null): void => {
    if (!overlayWatch?.report) return;
    const right = rightLayout(cols);
    const view = rightViews.currentId() ?? null;
    const tab = current();
    overlayWatch.report(buildAttachLayoutReport({
      size: { cols, rows },
      left: {
        shown: mouseLayout.sidebarWidth > 0,
        folded: !sidebarOpen,
        selected: tab?.wsId ?? selectedEmpty ?? null,
        groups: listMarks.heads,
      },
      selectedTab: tab?.tabId ?? null,
      selectedPane: selected ?? null,
      splitFocus,
      splits: !tiles && selected && splitGeo() ? splits.get(selected) ?? null : null,
      right: { hiddenBySize: right.forced, view, width: rightShown,
        shellPane: !tiles && rightShown > 0 && view === 'shell' ? rightViews.peek('shell')?.pane?.() ?? null : null },
      rightFocus,
      overlay,
      workspace: overlayWs(),
      baseFocus,
      dialog: newTab.isOpen() ? 'new-tab' : movePicker ? 'move-tab' : paneMenu ? 'pane-menu' : dropdown ? 'tab-list' : confirm ? 'confirmation' : null,
      dialogCapturesFocus: !!(paneMenu || newTab.isOpen() || confirm || movePicker),
      tiles,
    }));
  };
  const side: LayoutWatch['side'] = (command) => {
    if (finished || !rightPolicy) return { exitCode: 1, message: 'Side panel is unavailable' };
    if (tileMode) return { exitCode: 1, message: 'Leave tile view before changing the side panel' };
    switch (command.action) {
      case 'hide': hideRight(); break;
      case 'show':
      case 'view':
        if (command.action === 'view' && !(deps.rightViews ?? RIGHT_VIEWS).some(({ id }) => id === command.view))
          return { exitCode: 1, message: 'Side panel view is unavailable' };
        // Keep the requested state when narrow so it appears on the next resize.
        if (command.action === 'view' && command.view !== rightViews.currentId()) {
          rightViews.current()?.blur?.();
          rightViews.current()?.park?.();
          rightViews.pick(command.view);
        }
        rightOpen = true;
        rightWhere = '';
        log('els.side-tab', { action: command.action, view: rightViews.currentId() });
        relayout();
        break;
      case 'width': {
        const cols = deps.size().cols;
        const width = command.width.endsWith('%') ? Math.round(cols * Number.parseInt(command.width, 10) / 100) : Number(command.width);
        rightWant = resizedWant(width, 0, rightPolicy);
        log('els.side-tab', { action: 'width', width: rightWant });
        relayout();
        break;
      }
    }
    return { exitCode: 0, message: 'Side panel updated' };
  };
  const render = (frameOnly = false): void => {
    if (finished) return;
    if (tileMode) { renderTile(); return; }
    const { cols, rows: height } = deps.size();
    if (frameOnly && chrome && chrome.cols === cols && chrome.height === height && !newTab.isOpen() && !movePicker) {
      const kept = chrome;
      const layers = [...splitBoxes(), ...layerBoxes(cols, height), ...menuBoxes()];
      const right = rightBox(cols, height);
      deps.write(composeView({ cols, rows: height, sidebar: kept.sidebar, frame: shownFrame(), status: statusWithViewerHint(), buttons: buttonsLayout(cols).text,
        ...(kept.tabs.line !== undefined ? { tabRow: kept.tabs.line } : {}), ...(kept.overlay ? { overlay: kept.overlay } : {}), ...(layers.length ? { layers } : {}), ...(right ? { right } : {}), ...cursorProps(cols, height) }));
      reportLayout(cols, height);
      return;
    }
    const width = sidebarWidthFor(cols, sidebarOpen);
    // ELS-ONE-SPACE (decision 11-18): left = the spaces folded (no pane lines, no headings); top = the selected space's tabs.
    const shownBase = withCommands(everyRow(), lsAnswer);
    const shown = ceoBadgePane ? shownBase.map((row) => (row.pane === ceoBadgePane ? { ...row, ceoBadge: true } : row)) : shownBase;
    if (cols >= NARROW_BELOW_COLS) dropdown = false;             // widened: back to the side list
    const empty = selectedEmptySpace();
    syncRightWhere();
    const rightW = rightLayout(cols).width;
    if (!rightW && rightOpen) { if (rightFocus) { rightFocus = false; rightViews.current()?.blur?.(); } rightViews.current()?.park?.(); }   // hidden by size: keys back to the tab, no live stream
    const subUx = deps.subagentUx?.();
    if (selected?.startsWith('spectate:')) {
      frame = subUx?.spectatorScreen(selected) ?? frame;
    }
    const maxHeaderRows = maxSubagentHeaderRows(height, !empty);
    let tabs: ReturnType<typeof buildTabRow> = empty ? { line: ` ⭐ ${empty.name} `, tabs: [] } : buildTabRow(shown, selected, Math.max(10, cols - (width ? width + 1 : 0) - (rightW ? rightW + 1 : 0)), tabFirst, subUx, maxHeaderRows);
    let overlay: readonly string[] | undefined;
    dropHits = [];
    if (cols < NARROW_BELOW_COLS && (shown.length > 0 || emptySpaces().length > 0)) {
      const down = buildTabDropdown(shown, selected, dropdown && dropCursor && 'pane' in dropCursor ? dropCursor.pane : undefined, cols, Math.max(1, height - 3), emptySpaces(), selectedEmpty, dropdown && dropCursor && 'ws' in dropCursor ? dropCursor.ws : undefined);
      tabs = { line: down.line, tabs: [] };
      if (dropdown) { overlay = down.list; dropHits = down.hits; }
    }
    // Read at every paint so return/expiry removes the badge on the next poll, without trusting a pane title.
    let actingSeat: string | undefined;
    try { actingSeat = deps.actingSeat ? deps.actingSeat() : readActiveBaton(dirname(elsJournalPath()), Date.now())?.acting; } catch { /* unavailable is not an active badge */ }
    const recentlyIdle = new Set(shown.filter((row) => activeIdleGrace.has(row)).map(spaceTabKey));
    const list = width ? layoutSpaceList(shown, selected, width, height - 1, deps.env.HOME, ceoSideUnavailable ? -1 : ceoPendingRed, [...emptyCoordinatorSpaces(lsAnswer, rows), ...remoteEmpty], selectedEmpty, agentsGrouped ? 'grouped' : 'status', actingSeat, listTop, groupFolds, activeOnly, spacesTop, deps.loopFacts?.facts(), recentlyIdle, ceoOldestAgeMs, subUx) : undefined;
    listMarks = { heads: list?.groupHeads ?? [], ...(list?.foldAll ? { foldAll: list.foldAll } : {}), ...(list?.activeBox ? { active: list.activeBox } : {}) };
    listScroll = list?.scroll;
    spacesScroll = list?.spacesScroll;
    tabScroll = tabs.prev || tabs.next ? { first: tabs.first ?? 0, count: tabs.count ?? 0, more: !!tabs.next } : undefined;
    emptyHits = list?.emptySpaces ?? [];
    mouseLayout = { cols, rows: height, sidebarWidth: width, sidebar: list?.spaces ?? [], ...(list?.newBox ? { sidebarNew: list.newBox } : {}), tabs: tabs.tabs, ...(tabs.plus ? { plus: tabs.plus } : {}),
      ...(list?.scroll ? { sidebarScroll: list.scroll } : {}), ...(list?.spacesScroll ? { spacesScroll: list.spacesScroll } : {}), ...(list?.agentsTop !== undefined ? { agentsTop: list.agentsTop } : {}), ...(tabs.prev ? { tabPrev: tabs.prev } : {}), ...(tabs.next ? { tabNext: tabs.next } : {}) };
    chrome = { cols, height, width, tabs, ...(overlay ? { overlay } : {}), sidebar: list ? list.lines : null };
    paneTop = (tabs.line !== undefined ? 1 : 0) + (tabs.subagentHeaderLines?.length ?? 0);
    const layers = [...splitBoxes(), ...layerBoxes(cols, height), ...menuBoxes()];
    const right = rightBox(cols, height);
    const screen = composeView({ cols, rows: height, sidebar: list ? list.lines : null, frame: shownFrame(), status: statusWithViewerHint(), buttons: buttonsLayout(cols).text,
      ...(tabs.line !== undefined ? { tabRow: tabs.line } : {}), ...(tabs.subagentHeaderLines?.length ? { subagentHeader: tabs.subagentHeaderLines } : {}), ...(overlay ? { overlay } : {}), ...(layers.length ? { layers } : {}), ...(right ? { right } : {}), ...cursorProps(cols, height),
      // ELS-APP-RENDER-SINGLE-FRAME: the dialog is spliced into the same frame — one write, never a second overlay pass.
      ...(newTab.isOpen() ? { dialog: newTab.box(cols, height, width ? width + 1 : 0) } : movePicker ? { dialog: movePicker.picker.box(cols, height, width ? width + 1 : 0) } : {}) });
    deps.write(screen);
    reportLayout(cols, height);
  };
  const finish = (code: number, message: string, relaunch?: RelaunchView): void => {
    if (finished) return;
    finished = true;
    if (escapeTimer) clearTimeout(escapeTimer);
    if (retryTimer !== undefined) { clearTimeout(retryTimer); retryTimer = undefined; }
    escapePending = '';
    deps.clearInterval(timer);
    setDeferredPopup(undefined);
    if (tileTimer !== undefined) { deps.clearInterval(tileTimer); tileTimer = undefined; }
    remoteTiles.dispose();
    overlayWatch?.close(); overlayWatch = undefined;
    popupTerm.dispose();
    splitPanes.dispose();                                         // split-off shells keep running (the next els reattaches)
    rightViews.dispose();                                         // the side shell keeps running (the next els reuses it)
    generation++;
    attached?.detach();
    resolveDone({ code, message, ...(relaunch ? { relaunch } : {}) });
  };

  /** One attach wiring for one selection generation. D1a(ELS-SERVER-RESTART-SURVIVE): a server-away end keeps the
   *  screen as it was and waits for the poll to re-attach — the view does not end while the els server restarts. */
  const wire = (mine: number): Attached => deps.attach(selected!, paneSize(), {
    onFocus: (pane, acknowledge) => {
      void refresh(true).then(listed => {
        const accepted = listed && !finished && mine === generation && rows.some(row => row.pane === pane && row.state !== 'exited');
        acknowledge(accepted);
        if (accepted) select(pane);
      }, () => acknowledge(false));
    },
    onFrame: (next: AttachFrame) => {
      if (mine !== generation) return;
      note = noteAfterFrame(note);
      awaitingServer = false;
      reconnectGate.back();                                      // a frame came: the server is there
      // ELS-CLIENT-RECONNECT-ON-SERVER-RESTART: the first frame of a re-attach — the view is back where it was (scroll offset)
      // and the keys typed while the server was away go to this same pane, in order, once.
      if (restoreBack > 0) { const back = restoreBack; restoreBack = 0; if (next.back === 0) attached?.scroll(back); }
      const held = inputHold.drain();
      if (held) attached?.input(held);
      frame = next.screen;
      scroll = next.back;                // the server tells how far this frame is above the live bottom
      wheelPassthrough = next.wheelPassthrough === true;
      wheelRoute = next.wheelRoute ?? 'host';   // ELS-WHEEL-SCROLLBACK: the frame carries the pane's own wheel lane
      // ELS-OP-INPUT-FLICKER: a view that is not the pane's size owner never re-asserts — it letterboxes.
      if (next.sizeOwner === false) sizeReassert.reset();
      else if (Number.isInteger(next.cols) && Number.isInteger(next.rows)) sizeReassert.frame(next.pane, { cols: next.cols, rows: next.rows }, paneSize());
      render(true);
    },
    onError: (message) => { if (mine === generation) { note = message; render(); } },
    // ELS-DRAG-COPY: the pane program copied its own selection (OSC 52) — on to the person's clipboard, said on the status line.
    onClipboard: (text) => {
      if (mine !== generation) return;
      try { (deps.copy ?? ((copied: string) => copyText(copied, deps.env, deps.write)))(text); note = `Copied ${[...text].length} characters`; } catch { note = 'Copy failed'; }
      render(true);
    },   // typing refused (view-only attach): said, not swallowed
    onEnd: (code, reason) => {
      if (mine !== generation) return;
      attached = undefined;
      // ELS-LAST-TAB-EXIT (OP #102044): like herdr — the last of this host's panes ending closes the view (code 0; the
      // server and every other client go on); otherwise the focus moves to the next live pane (the exited one is then
      // closed by the list's clean-up, as when the selection leaves it).
      if (reason === 'pane exited') {
        const live = (row: PaneRow): boolean => row.pane !== selected && row.state !== 'exited';
        const at = rows.findIndex((row) => row.pane === selected);
        const next = rows.slice(at + 1).find(live) ?? rows.slice(0, Math.max(at, 0)).reverse().find(live);
        if (!next) { finish(0, ''); return; }
        note = 'pane exited';
        select(next.pane);
        void refresh();
        return;
      }
      // D1a(ELS-SERVER-RESTART-SURVIVE): the server going away is not the end of the view — the screen stays, the
      // status line says so, and the next successful poll re-attaches (every attach starts with the pane's current
      // screen, so the pane comes back as it was).
      if (code !== 0 && isServerAway(reason)) { if (!serverAway(reason)) return; if (restoreBack === 0) restoreBack = scroll; awaitingServer = true; note = reconnectNote(); render(); return; }
      // Any other end (a refusal at the door, an unknown pane, a malformed stream) is real: say why and do NOT re-attach.
      if (code !== 0) note = reason;
      void refresh();
    },
  });

  const flushEmptyFocus = (): void => {
    if (!emptyFocusPending || emptyFocusInFlight) return;
    emptyFocusInFlight = true;
    focusWrite = focusWrite.then(async () => {
      const ws = emptyFocusPending;
      if (!ws) return;
      const result = await deps.request({ op: 'focus-empty', ws });
      if (result.exitCode === 0 && emptyFocusPending === ws) emptyFocusPending = undefined;
      // A later pane selection must win over a delayed empty-space write.
      if (!finished && selected && !current()?.remote && attached) {
        generation++; attached.detach(); attached = wire(generation);
      }
    }).catch(() => {}).finally(() => { emptyFocusInFlight = false; });
  };
  const selectEmpty = (ws: string): void => {
    if (emptyCoordinatorSpaces(lsAnswer, rows).some(space => space.wsId === ws)) {
      emptyFocusPending = ws;
      flushEmptyFocus();
    }
    generation++; attached?.detach(); attached = undefined; selected = undefined; awaitingServer = false;
    inputHold.drain(); restoreBack = 0;
    selectedEmpty = ws; wrapped = false; frame = ''; scroll = 0; wheelPassthrough = false; wheelRoute = 'host'; readError = ''; note = '';
    render();
  };

  const select = (pane: string | undefined, back = 0): void => {
    if (finished || (pane === selected && attached)) return;      // after the app ended nothing attaches or is remembered
    if (pane && pane.startsWith('capsule:')) {
      const workerId = pane.slice('capsule:'.length);
      note = `Opening spectator ${workerId}…`;
      render();
      void deps.request({ op: 'capsule', action: 'open', workerId }).then(async (answer) => {
        if (finished) return;
        if (answer.exitCode !== 0) { note = answer.message; render(); return; }
        let openedPane: string | undefined;
        try { openedPane = (JSON.parse(answer.message) as { pane?: string }).pane; } catch { /* ignore */ }
        await refresh(true, openedPane);
        if (openedPane) select(openedPane);
      }, () => { if (!finished) { note = 'Failed to open capsule spectator'; render(); } });
      return;
    }
    selectedEmpty = undefined;
    emptyFocusPending = undefined;
    splitFocus = undefined; paneMenu = undefined; dividerDrag = undefined;   // ELS-RIGHTCLICK-SPLIT: the keys go to the new tab's own pane
    wrapped = false;                                             // any move other than the wrap itself ends the wrap
    if (pane !== selected) { inputHold.drain(); restoreBack = back; }   // keys held for one pane never go to another
    generation++;
    const mine = generation;
    sizeReassert.reset();
    attached?.detach();
    attached = undefined;
    selected = pane;
    listTop = undefined;
    spacesTop = undefined;
    tabFirst = undefined;
    frame = '';
    scroll = 0;
    wheelPassthrough = false;
    wheelRoute = 'host';
    readError = '';
    remember();
    if (pane && remoteRows.some((row) => row.pane === pane)) {
      pushRemoteSize();
      void showRemote(mine);                                    // read-only: a polled screen, no live attach
    } else if (pane && pane.startsWith('spectate:') && !everyRow().some((row) => row.pane === pane)) {
      frame = deps.subagentUx?.()?.spectatorScreen(pane) ?? `Subagent spectator · ${pane.slice('spectate:'.length)}`;
    } else if (pane) {
      attached = wire(mine);
    }
    render();
  };

  /** D1a(ELS-SERVER-RESTART-SURVIVE): the server answered the poll again — re-attach to the same pane without
   *  clearing the screen; the first frame of the new attach repaints the pane as it was (same child, same bytes). */
  const reattach = (): void => {
    if (finished || attached || !awaitingServer || !selected || current()?.remote) return;
    awaitingServer = false;
    generation++;
    attached = wire(generation);
  };

  /**
   * Paint the selected other-host pane: one federated read, shown as the centre screen. A stale answer — the selection moved, or
   * a newer read was started before this one came back — is dropped. A refusal AND a throw are shown the same way: a blank
   * screen and the reason in `readError`, a channel of its own so a poll never wipes a note the person is reading.
   */
  const showRemote = async (mine: number): Promise<void> => {
    const row = current();
    if (!deps.remote || !row?.remote) return;
    const request = ++readSeq;
    let answer: ElsResult;
    try { answer = await deps.remote.read(row.pane); }
    catch (error) { answer = { exitCode: 1, message: `els: ${error instanceof Error ? error.message : String(error)}` }; }
    if (finished || mine !== generation || request !== readSeq) return;
    if (answer.exitCode === 0) { frame = answer.message; readError = ''; } else { frame = ''; readError = answer.message; }
    render();
  };
  /** The other hosts' panes are gone (the list failed or threw): no stale rows, and a remote selection moves to a local pane. */
  const dropRemote = (): void => {
    const wasRemote = remoteRows.some(row => row.pane === selected);
    remoteRows = [];
    remoteEmpty = [];
    if (selectedEmpty && !emptyCoordinatorSpaces(lsAnswer, rows).some((space) => space.wsId === selectedEmpty)) { select(rows[0]?.pane); return; }
    readError = '';
    if (wasRemote && selected && !everyRow().some((row) => row.pane === selected)) select(rows.find((row) => row.state !== 'exited')?.pane ?? rows[0]?.pane);
    else render();
  };
  /** Re-read the other hosts' panes (own guard and cadence: a host that is down for 2 s must not slow the local list). */
  const refreshRemote = async (): Promise<void> => {
    if (!deps.remote || finished) return;
    if (remoteBusy) { remoteAgain = true; return; }               // never overlapping; the due poll runs once this one ends
    remoteBusy = true;
    const downAfter = deps.remote.tolerance?.downAfterFailures ?? 1;
    try {
      let answer: ElsResult;
      try { answer = await deps.remote.list(); }
      catch (error) { answer = { exitCode: 1, message: `els: ${error instanceof Error ? error.message : String(error)}` }; }
      if (finished) return;
      if (answer.exitCode !== 0) {
        // ELS-REMOTE-LS-TOLERANCE: one failed list keeps the last known rows as they were; only N in a row drop them.
        remoteListFailures += 1;
        if (remoteListFailures >= downAfter) { remoteStatus = '원격 목록 확인 불가'; dropRemote(); }
        return;
      }
      remoteListFailures = 0;
      // down N times in a row: stale «✕» · down fewer times: the last rows stay as they were (hostReachVerdict — one rule with the agents list view)
      const verdict = hostReachVerdict(answer.message, hostFailures, downAfter);
      const downHosts: ReadonlySet<string> = verdict?.down ?? new Set<string>();
      const graceHosts: ReadonlySet<string> = verdict?.grace ?? new Set<string>();
      const hostOrder: readonly string[] = verdict?.order ?? [];
      if (verdict) {
        hostFailures.clear();
        for (const [name, count] of verdict.failures) hostFailures.set(name, count);
        remoteStatus = verdict.status;
      } else remoteStatus = '원격 목록 확인 불가';
      // ELS-REMOTE-MARKER: a host reported down keeps its last known panes in the list, so they do not silently vanish; they
      // are replaced as soon as the host answers again. ELS-REMOTE-LS-TOLERANCE: each host's rows keep their place in the list
      // (host blocks in their previous order), unchanged while the host is in grace, marked stale «✕» once it is down.
      const wasRemote = remoteRows.some(row => row.pane === selected);
      const fresh = withDisplay(parseRemoteRows(answer.message, deps.seatDisplay?.hands));
      const freshEmpty = emptyRemoteCoordinators(answer.message, fresh);
      const keptOf = <T extends { readonly remote?: string; readonly stale?: boolean }>(host: string, previous: readonly T[]): T[] =>
        graceHosts.has(host) ? previous.filter((item) => item.remote === host)
          : downHosts.has(host) ? previous.filter((item) => item.remote === host).map((item) => ({ ...item, stale: true }))
            : [];
      const order = [...new Set([...remoteRows.map((row) => row.remote ?? ''), ...remoteEmpty.map((space) => space.remote), ...hostOrder,
        ...fresh.map((row) => row.remote ?? ''), ...freshEmpty.map((space) => space.remote)])];
      const nextRows: PaneRow[] = [];
      const nextEmpty: typeof remoteEmpty = [];
      for (const host of order) {
        const hostRows = fresh.filter((row) => (row.remote ?? '') === host);
        const hostEmpty = freshEmpty.filter((space) => space.remote === host);
        if (hostRows.length > 0 || hostEmpty.length > 0 || !(graceHosts.has(host) || downHosts.has(host))) { nextRows.push(...hostRows); nextEmpty.push(...hostEmpty); continue; }
        nextRows.push(...keptOf(host, remoteRows));
        nextEmpty.push(...keptOf(host, remoteEmpty));
      }
      remoteRows = nextRows;
      remoteEmpty = nextEmpty;
      activeIdleGrace.observe([...rows, ...remoteRows]);
      if (selectedEmpty && !remoteEmpty.some((space) => space.wsId === selectedEmpty)
        && !emptyCoordinatorSpaces(lsAnswer, rows).some((space) => space.wsId === selectedEmpty)) {
        const next = everyRow().find((row) => row.wsId === selectedEmpty)?.pane ?? rows[0]?.pane;
        select(next); return;
      }
      if (wasRemote && selected && !everyRow().some((row) => row.pane === selected)) { select(rows.find((row) => row.state !== 'exited')?.pane ?? rows[0]?.pane); return; }
      if (tileMode) { renderTile(); syncRemoteTiles(); }
      else if (current()?.remote) await showRemote(generation); else render();
    } finally {
      remoteBusy = false;
      if (remoteAgain && !finished) { remoteAgain = false; void refreshRemote(); }
    }
  };

  /** Re-read the list; keep the selection when its pane still exists, else the neighbour that took its place. */
  const refresh = async (afterCreate = false, initialPane?: string): Promise<boolean> => {
    let answer: ElsResult;
    try { answer = await deps.request({ op: 'ls' }); }
    catch (error) { if (afterCreate) return false; throw error; }
    if (finished) return false;
    if (answer.exitCode !== 0) {
      if (afterCreate) return false;
      // D1a(ELS-SERVER-RESTART-SURVIVE): a server lost after a good list is waited out — the screen stays and this
      // poll asks again; before the first good list the message goes out as it always did.
      if (everListed && isServerAway(answer.message)) { if (!serverAway(answer.message)) return false; if (selected && !attached) awaitingServer = true; note = reconnectNote(); render(); return false; }
      finish(1, answer.message); return false;
    }
    everListed = true;
    // The list answers again: the spell ends here — unless a re-attach is still owed (a list that answers while every attach
    // keeps failing must not reset the give-up window); then only the first frame ends it.
    // An idle pane sends no frame that could end the note: with its attach still open, the list's answer ends it.
    if (!awaitingServer) { reconnectGate.back(); if (attached) note = noteAfterFrame(note); }
    if (selectedEmpty && selectedEmpty === emptyFocusPending) flushEmptyFocus();
    const before = rows;
    rows = withDisplay(parsePaneRows(answer.message));
    popupRows = rows.filter(isPopupRow);                         // ELS-POPUP-TERM: the reserved workspace stays out of every view
    rows = rows.filter((row) => !isPopupRow(row));
    sideShellRows = rows.filter((row) => row.workspace === SIDE_SHELL_WS);   // ELS-RIGHT-SIDETAB: the side shell is never a tab
    rows = rows.filter((row) => row.workspace !== SIDE_SHELL_WS);
    // ELS-RIGHTCLICK-SPLIT: split-off shells are never tabs. A split pane that is gone leaves its tab's tree; a local tab that
    // closed (listed before, not now) takes its split-off shells with it.
    splitRows = rows.filter((row) => row.workspace === SPLIT_WS);
    rows = rows.filter((row) => row.workspace !== SPLIT_WS);
    if (splits.size > 0) {
      const alive = new Set(splitRows.filter((row) => row.state !== 'exited').map((row) => row.pane));
      let changed = false;
      for (const [main, tree] of [...splits]) {
        const closedTab = before.some((row) => row.pane === main) && !rows.some((row) => row.pane === main && row.state !== 'exited');
        if (closedTab) { for (const pane of leavesOf(tree).slice(1)) void deps.request({ op: 'close', pane, confirmed: true }).catch(() => undefined); splits.delete(main); changed = true; continue; }
        const next = pruneTree(tree, (pane) => pane === main || alive.has(pane));
        if (next !== tree) { changed = true; if (next) splits.set(main, next); else splits.delete(main); }
      }
      if (splitFocus && !alive.has(splitFocus)) splitFocus = undefined;
      if (changed) { remember(); const size = paneSize(); attached?.resize(size.cols, size.rows); }
    }
    activeIdleGrace.observe([...rows, ...remoteRows]);
    lsAnswer = answer.message;
    staleClient = Boolean(deps.relaunch && deps.ownBuild && clientIsStale(deps.ownBuild, answer.message));
    const offer = staleClient
      ? JSON.parse(answer.message) as { serverBuild: { sha: string }; clientRefreshSha?: string }
      : undefined;
    const offeredSha = offer?.serverBuild.sha;
    if (offer?.clientRefreshSha !== refreshSha) {
      refreshSha = offer?.clientRefreshSha;
      if (refreshSha === offeredSha) nextInstallCheck = (deps.now ?? Date.now)();
    }
    if (offeredSha !== staleSha) {
      staleSha = offeredSha;
      staleSince = (deps.now ?? Date.now)();
      nextInstallCheck = staleSince;
    }
    try {
      const listed = JSON.parse(answer.message) as { sideMissions?: unknown; sideAsks?: unknown };
      sideMissions = listed.sideMissions && typeof listed.sideMissions === 'object' && !Array.isArray(listed.sideMissions) ? listed.sideMissions as Record<string, MissionSummary> : {};
      sideAsks = Array.isArray(listed.sideAsks) ? (listed.sideAsks as unknown[]).flatMap((one) => {
        const ask = one as { id?: unknown; title?: unknown; tab?: unknown } | null;
        return ask && typeof ask.id === 'string' && typeof ask.title === 'string' ? [{ id: ask.id, title: ask.title, ...(typeof ask.tab === 'string' ? { tab: ask.tab } : {}) }] : [];
      }) : [];
    } catch { sideMissions = {}; sideAsks = []; }
    try {
      const side = (JSON.parse(answer.message) as { ceoSide?: { pendingRed?: unknown; oldestAgeMs?: unknown; badgePane?: unknown } }).ceoSide;
      ceoSideUnavailable = side !== undefined && (side as { error?: unknown }).error === 'unavailable';
      ceoPendingRed = typeof side?.pendingRed === 'number' && Number.isSafeInteger(side.pendingRed) && side.pendingRed > 0
        ? Math.min(side.pendingRed, 99) : 0;
      ceoOldestAgeMs = typeof side?.oldestAgeMs === 'number' && Number.isFinite(side.oldestAgeMs) && side.oldestAgeMs >= 0
        ? side.oldestAgeMs : undefined;
      ceoBadgePane = typeof side?.badgePane === 'string' && side.badgePane ? side.badgePane : undefined;
    } catch { ceoPendingRed = 0; ceoOldestAgeMs = undefined; ceoBadgePane = undefined; ceoSideUnavailable = false; }   // a listing without a CEO side is «no CEO inbox yet», not an alarm
    // ELS-FIRST-RUN-LIVE-PANE (OP #102204): an exited pane stays in the list, dimmed — it is never closed automatically.
    if (selected && (!everyRow().some((row) => row.pane === selected) || (awaitingServer && current()?.state === 'exited'))) {
      const old = before.find(row => row.pane === selected);
      const sameSpace = rows.filter(row => row.wsId === old?.wsId && row.state !== 'exited');
      const empty = emptyCoordinatorSpaces(lsAnswer, rows).find(space => space.wsId === old?.wsId);
      awaitingServer = false;
      if (empty) { selectEmpty(empty.wsId); return true; }
      const was = before.findIndex((row) => row.pane === selected);
      select((sameSpace.find(row => row.spaceCoordinator) ?? sameSpace[0] ?? rows[Math.min(Math.max(was, 0), rows.length - 1)])?.pane);
      return true;
    }
    if (selectedEmpty && ![...emptyCoordinatorSpaces(lsAnswer, rows), ...remoteEmpty].some((space) => space.wsId === selectedEmpty)) {
      const next = everyRow().find((row) => row.wsId === selectedEmpty && row.state !== 'exited');
      if (next) { select(next.pane); return true; }
      selectedEmpty = undefined;
    }
    if (resume?.emptyWorkspace && [...emptyCoordinatorSpaces(lsAnswer, rows), ...remoteEmpty].some(space => space.wsId === resume?.emptyWorkspace)) {
      selectEmpty(resume.emptyWorkspace);
    }
    if (resume?.pane && everyRow().some(row => row.pane === resume?.pane && row.state !== 'exited')) {
      const saved = resume;
      select(saved.pane, saved.back);
      if (saved.splitPane && saved.pane && splits.has(saved.pane) && leavesOf(splits.get(saved.pane)!).includes(saved.splitPane)) splitFocus = saved.splitPane;
    }
    if (!selected && !selectedEmpty && !initialPane) {
      let workspaceId: string | undefined;
      try { workspaceId = (JSON.parse(lsAnswer) as { lastFocus?: { workspaceId?: string } }).lastFocus?.workspaceId; } catch { /* legacy */ }
      const empty = emptyCoordinatorSpaces(lsAnswer, rows).find(space => space.wsId === workspaceId);
      if (empty) { selectEmpty(empty.wsId); return true; }
    }
    if (!selected && !selectedEmpty && rows.length > 0) {
      // First view (ELS-FIRST-RUN-LIVE-PANE): the live pane it was left on, else the first live one in this folder's space,
      // else any live one; nothing live (every pane exited) → a fresh $SHELL pane in this folder's space, attached.
      const live = rows.filter((row) => row.state !== 'exited' && !row.capsuleHeadless);
      if (live.length === 0) {
        if (!automaticCreateAttempted) { automaticCreateAttempted = true; await create(undefined, undefined, true); }
        return true;
      }
      const folder = basename(deps.cwd) || 'els';
      let focus: { workspaceId?: string; tabId?: string; paneId?: string } | undefined;
      try { focus = (JSON.parse(lsAnswer) as { lastFocus?: typeof focus }).lastFocus; } catch { /* legacy listing */ }
      const restored = focus && live.find(row => row.wsId === focus!.workspaceId && row.tabId === focus!.tabId && row.pane === focus!.paneId);
      // A stale target stays in its original space, preferring that space's coordinator.
      const inSpace = focus && live.filter(row => row.wsId === focus!.workspaceId);
      const fallback = inSpace && (inSpace.find(row => row.spaceCoordinator) ?? inSpace[0]);
      select((live.find((row) => row.pane === initialPane) ?? restored ?? fallback
        ?? (!focus ? live.find((row) => row.pane === remembered.lastPane) : undefined)
        ?? live.find((row) => row.workspace === folder) ?? live[0]!).pane);
      return true;
    }
    if (awaitingServer && !attached && selected && !current()?.remote) reattach();   // D1a(ELS-SERVER-RESTART-SURVIVE): the server is back
    render();
    return true;
  };

  // ELS-ONE-SPACE: n/p and 1-9 move between the tabs of the selected space (herdr's tabs); w walks the same tabs further —
  // it wraps inside the space (never into the next one), and the wrap done, the next `w` steps to the next space.
  // decision 11-18 test 원문: 두 번째 w는 «wraps inside w1, never into w2», 세 번째 w가 p3(w2)에, 1탭 스페이스는 w 한 번에 다음 스페이스로.
  const nextTab = (): void => {
    const tabs = spaceTabs();
    if (tabs.length === 0) return;
    if (wrapped || tabs.length === 1) { wrapped = false; nextWorkspace(); return; }   // one tab: nothing to walk — step at once
    const at = Math.max(0, tabs.findIndex((row) => row.pane === selected));
    if (at < tabs.length - 1) select(tabs[at + 1]!.pane);
    else { select(tabs[0]!.pane); wrapped = true; }                                    // wrap to the first tab of this space
  };
  const spaceTabs = (): PaneRow[] => {
    const all = logicalSpaceRows(everyRow()).filter((row) => !row.capsuleHeadless);          // HND-ONE-SPACE: the tab row of HND walks every host's hands
    const ws = all.find((row) => row.pane === selected)?.wsId ?? all[0]?.wsId;
    return all.filter((row) => row.wsId === ws);
  };
  const move = (step: number): void => {
    const tabs = spaceTabs();
    if (tabs.length === 0) return;
    const at = Math.max(0, tabs.findIndex((row) => row.pane === selected));
    select(tabs[(at + step + tabs.length) % tabs.length]!.pane);
  };
  const nextWorkspace = (): void => {
    const all = logicalSpaceRows(everyRow());
    const targets = dropdownTargets(withCommands(all, lsAnswer), emptySpaces());
    const order: { ws: string; target: DropdownTarget }[] = [];
    for (const target of targets) {
      const ws = 'ws' in target ? target.ws : all.find((row) => row.pane === target.pane)?.wsId;
      if (ws && !order.some((entry) => entry.ws === ws)) order.push({ ws, target });
    }
    if (!order.length) return;
    const at = order.findIndex((entry) => entry.ws === (selectedEmpty ?? all.find((row) => row.pane === selected)?.wsId));
    const next = order[(at + 1) % order.length]!.target;
    if ('ws' in next) selectEmpty(next.ws); else select(next.pane);
  };

  const create = async (workspace: string | undefined, what: { command: readonly string[]; title: string } = { command: [], title: '' }, automatic = false): Promise<boolean | 'unknown'> => {
    // A manual request may already have reached the server even while its result is pending or unknown.
    // Never start a separate automatic creation after it, including from a concurrent poll.
    if (!automatic) automaticCreateAttempted = true;
    // The selected local pane belongs only to its own workspace; never carry a
    // cwd across a workspace switch (or from a remote pane). Read the owner at
    // creation time rather than using the potentially stale displayed list.
    const source = current();
    const sourceGeneration = generation;
    let creationCwd = deps.cwd;
    if (workspace) {
      try {
        const latest = await deps.request({ op: 'ls' });
        if (finished) return false;
        if (sourceGeneration !== generation) { note = 'Selection changed; retry creation'; render(); return false; }
        if (latest.exitCode !== 0) { note = latest.message; render(); return false; }
        const listed = JSON.parse(latest.message) as { panes?: unknown; workspaces?: { id?: string; name?: string; rootCwd?: string }[] };
        if (!Array.isArray(listed.panes)) throw new Error('missing panes');
        const target = listed.workspaces?.find((ws) => ws.id === workspace || ws.name === workspace);
        const sameSource = source && !source.remote && (source.wsId === workspace || source.workspace === workspace);
        const fresh = sameSource ? parsePaneRows(latest.message).find((row) => row.pane === source.pane && row.wsId === source.wsId && row.state !== 'exited') : undefined;
        if (target || sameSource || selectedEmpty === workspace) creationCwd = fresh?.cwd || target?.rootCwd || deps.env.HOME || deps.cwd;
      } catch { note = 'Cannot read current pane cwd'; render(); return false; }
    }
    const input = withNewDefaults({ command: [...what.command], ...(workspace ? { ws: workspace } : {}), ...(what.title ? { title: what.title } : {}) }, deps.env, creationCwd);
    let made: ElsResult;
    try { made = await deps.request({ op: 'new', ...input }); }
    catch { note = 'Creation outcome unknown; inspect tabs before retry'; render(); return 'unknown'; }
    if (finished) return false;                                   // ctrl+b q while the server was answering: done means done
    if (made.transport?.outcome === 'unknown') { note = 'Creation outcome unknown; inspect tabs before retry'; render(); return 'unknown'; }
    if (made.exitCode !== 0) {
      if (automatic && made.transport?.outcome === 'not-sent') automaticCreateAttempted = false;
      note = made.message; render(); return false;
    }
    let pane: string;
    try { const parsed = JSON.parse(made.message) as { pane?: unknown }; if (typeof parsed.pane !== 'string' || !parsed.pane) throw new Error('missing pane'); pane = parsed.pane; }
    catch { note = 'Creation outcome unknown; inspect tabs before retry'; render(); return 'unknown'; }
    const listed = await refresh(true);
    if (finished) return false;
    if (!listed || !rows.some((row) => row.pane === pane)) {
      note = 'Creation confirmed but tab not listed; inspect tabs before retry'; render(); return 'unknown';
    }
    select(pane);
    return true;
  };
  // ELS-VOICE-CONTROL-POPUP (OP #101876): steps run as the same els requests the keys use (new · close · close-workspace ·
  // reorder) — the control door gets structure ops in its own cell (ELS-DOOR-STRUCT-OPS). Names are what the person said.
  const findTab = (name: string): PaneRow | undefined => spaceTabs().find((row) => row.pane === name || tabName(row.title) === name);
  const findSpace = (name: string): PaneRow | undefined => rows.find((row) => row.workspace === name || row.wsId === name);
  const voiceDoor: VoiceDoor = {
    async run(step) {
      const a = step.args;
      const answer = async (request: ElsRequest): Promise<{ ok: boolean; message: string }> => {
        const done = await deps.request(request);
        return { ok: done.exitCode === 0, message: done.message };
      };
      switch (step.op) {
        case 'tab.new': case 'pane.new': { const ok = await create(a.workspace ?? (current() && !current()!.remote ? current()!.workspace : undefined), { command: [], title: a.title ?? '' }); return { ok: ok === true, message: ok === true ? '' : note }; }
        case 'workspace.create': { const ok = await create(a.name ?? freshWorkspaceName()); return { ok: ok === true, message: ok === true ? '' : note }; }
        case 'tab.close': case 'pane.close': { const row = findTab(a.tab ?? a.pane ?? ''); return row && !row.remote ? answer({ op: 'close', pane: row.pane, confirmed: true }) : { ok: false, message: `${a.tab ?? a.pane} 탭 없음` }; }
        case 'workspace.close': { const row = findSpace(a.workspace ?? ''); return row ? answer({ op: 'close-workspace', ws: row.wsId, confirmed: true }) : { ok: false, message: `${a.workspace} 공간 없음` }; }
        case 'workspace.move': { const row = findSpace(a.workspace ?? ''); const before = a.before ? findSpace(a.before)?.wsId : undefined; return row ? answer({ op: 'reorder', kind: 'workspace', id: row.wsId, ...(before ? { before } : {}) }) : { ok: false, message: `${a.workspace} 공간 없음` }; }
        case 'tab.move': {
          const row = a.tab ? findTab(a.tab) : current();
          const target = [...rows.map(r => ({ wsId: r.wsId, name: r.workspace })), ...emptyCoordinatorSpaces(lsAnswer, rows)]
            .find(ws => ws.wsId === a.workspace || ws.name === a.workspace);
          if (!row || row.remote || !target) return { ok: false, message: '탭 또는 공간 없음' };
          const listed = JSON.parse(lsAnswer) as { panes?: { pane: string; tab: string }[] };
          const tab = listed.panes?.find(p => p.pane === row.pane)?.tab;
          return tab ? answer({ op: 'move-tab', tab, ws: target.wsId }) : { ok: false, message: '탭 없음' };
        }
        case 'pane.focus': { const row = findTab(a.pane ?? a.tab ?? ''); if (!row) return { ok: false, message: `${a.pane ?? a.tab} 없음` }; select(row.pane); return { ok: true, message: '' }; }
        default: return { ok: false, message: '아직 없는 동작 (ELS-DOOR-STRUCT-OPS)' };
      }
    },
  };
  const voice = createVoicePopup({
    plan: (text) => planVoice(text, { ...(deps.voiceModel ? { llm: deps.voiceModel } : {}), context: { workspaces: [...new Set(rows.map((row) => row.workspace))], tabs: spaceTabs().map((row) => tabName(row.title)), ...(current() ? { current: current()!.workspace } : {}) } }),
    door: voiceDoor,
    changed: () => { if (!voice.isOpen() && voice.lastMessage()) { note = voice.lastMessage(); void refresh(); } else render(); },
  });

  // ELS-NEW-TAB-NAME-WIDGET: the typed name goes to the `new` request's title ONLY (cleaned and capped in the prompt); never to the pane.
  let renameTarget: string | undefined;
  let steerCapsuleTarget: { readonly workerId: string; readonly pane: string } | undefined;
  let unresolvedTabTarget: { workspace: string | undefined; priorPaneIds: ReadonlySet<string>; expectedTitle: string } | undefined;
  const retryInFlightWorkspaces = new Set<string>();
  const newTab = createNewTabPrompt({
    title: () => steerCapsuleTarget ? 'Steer capsule' : renameTarget ? 'Rename tab' : '새 탭 이름',
    verifyBeforeRetry: async () => {
      if (renameTarget || steerCapsuleTarget) return 'allow';
      const targetWorkspace = unresolvedTabTarget?.workspace;
      let lsResult: ElsResult | null = null;
      try {
        lsResult = await deps.request({ op: 'ls' });
      } catch {
        lsResult = null;
      }
      const verdict = verifyWorkspaceListingForRetry({
        lsResult,
        targetWorkspace,
        inFlightWorkspaces: retryInFlightWorkspaces,
        priorPaneIds: unresolvedTabTarget?.priorPaneIds,
        expectedTitle: unresolvedTabTarget?.expectedTitle,
      });
      if (verdict === 'already-exists') {
        unresolvedTabTarget = undefined;
        note = 'Tab already created; duplicate avoided';
        void refresh();
      } else if (verdict !== 'allow') {
        note = verdict === 'workspace-conflict'
          ? 'Workspace changed; retry refused'
          : 'List check failed; retry refused';
      }
      return verdict;
    },
    save: async (name) => {
      if (steerCapsuleTarget) {
        const target = steerCapsuleTarget;
        if (!name.trim()) { note = 'Enter steer directive'; return false; }
        steerCapsuleTarget = undefined;
        try {
          const answer = await deps.request({ op: 'capsule', action: 'steer', workerId: target.workerId, pane: target.pane, input: name });
          note = answer.exitCode === 0 ? `Steered ${target.workerId}` : answer.message;
          await refresh();
          return answer.exitCode === 0;
        } catch { note = 'Steer failed'; return false; }
      }
      if (renameTarget) {
        if (!name.trim()) { note = 'Enter a tab name'; return false; }
        try {
          const answer = await deps.request({ op: 'rename', kind: 'tab', id: renameTarget, name });
          if (answer.exitCode !== 0) { note = answer.message; return false; }
          renameTarget = undefined; await refresh(); return true;
        } catch { note = 'Rename failed'; return false; }
      }
      const target = unresolvedTabTarget ?? {
        workspace: localCreationTarget(),
        priorPaneIds: new Set(rows.map((r) => r.pane)),
        expectedTitle: name,
      };
      const wsKey = target.workspace;
      if (wsKey) retryInFlightWorkspaces.add(wsKey);
      try {
        const result = await create(target.workspace, { command: [], title: name });
        if (result === 'unknown') unresolvedTabTarget = target;
        else if (result === true) unresolvedTabTarget = undefined;
        return result;
      } finally {
        if (wsKey) retryInFlightWorkspaces.delete(wsKey);
      }
    },
    changed: () => render(),
  });
  const freshWorkspaceName = (): string => {
    const base = basename(deps.cwd) || 'els';
    const taken = new Set([...rows.map((row) => row.workspace), ...emptyCoordinatorSpaces(lsAnswer, rows).map((space) => space.name)]);
    if (!taken.has(base)) return base;
    for (let n = 2; ; n++) if (!taken.has(`${base}-${n}`)) return `${base}-${n}`;
  };

  /** The ctrl+b keys that open things over the view (they work on an empty workspace too). true = handled. */
  const viewAction = (action: KeyAction): boolean => {
    switch (action) {
      case 'help': toggleShortcuts(); return true;               // ELS-SHORTCUTS-POPUP: every key at a glance
      case 'voice': voice.open(); return true;                   // ELS-VOICE-CONTROL-POPUP: say it to els
      case 'sidechat': { const over = current(); const ws = overlayWs(); void deps.request({ op: 'overlay', action: 'open', kind: 'sidechat', props: over && !over.remote ? { pane: over.pane } : {}, ...(ws ? { ws } : {}) }).catch(() => undefined); return true; }   // ELS-SIDECHAT · A1: the pane under it, for ctrl+o context
      case 'obsidian': toggleObsidian(); return true;            // ELS-OBSIDIAN-KEY: open/close this workspace's Obsidian popup
      case 'cycle-focus': cycleFocus(); return true;             // ELS-SIDECHAT-EDGE A2: focus ring over the layers and the pane
      case 'memo': { const ws = overlayWs(); void deps.request({ op: 'overlay', action: 'open', kind: 'memo', props: {}, ...(ws ? { ws } : {}) }).catch(() => undefined); return true; }   // ELS-MEMO: the memo pad
      case 'files': openFiles(); return true;                    // ELS-FILES: the file browser popup
      case 'popup-term': toggleTerm(); return true;              // ELS-POPUP-TERM: show / hide the popup terminal
      case 'escape': return true;                                // ctrl+b Esc: only the popup terminal reads it (termAction)
      case 'move-layer': startLayerMove(); return true;          // ELS-POPUP-MOVE/RESIZE: move · resize the focused layer
      case 'quit': quitSpace(); return true;                     // ELS-EXIT-BG-BUTTONS: ✕ Quit by key (ctrl+b q = ⏏ Background)
      // ELS-RIGHT-SIDETAB (대표 12-02): the right slot — e show/collapse · E next view · T shell · F files · < > border · . follow.
      case 'right-toggle': if (rightOpen && !rightLayout(deps.size().cols).forced) hideRight(); else showRight(); return true;
      case 'right-cycle': { const before = rightViews.current(); const next = rightViews.cycle(); if (next) before?.park?.(); if (!next) { note = 'Side panel: only one view'; render(); return true; } showRight(); return true; }
      case 'right-shell': showRight('shell'); return true;
      case 'right-files': showRight('files'); return true;
      case 'right-obsidian': showRight('obsidian'); return true;
      case 'right-sim': {
        const row = current();
        const target = row?.seat || row?.title.replace(/\s+\[build [^\]]+\]$/, '');
        const previous = rightViews.currentId();
        const found = !!target && rightViews.pick('sim') && !!rightViews.current()?.target?.(target);
        if (found) {
          if (previous && previous !== 'sim') rightViews.peek(previous)?.park?.();
          showRight('sim');
        }
        else {
          if (previous) rightViews.pick(previous);
          note = 'No simulation scenes for this tab';
          render();
        }
        return true;
      }
      case 'right-wider': resizeRight(rightPolicy?.resizeStepCols ?? 0); return true;
      case 'right-narrower': resizeRight(-(rightPolicy?.resizeStepCols ?? 0)); return true;
      case 'right-attach': attachSideShell('last'); return true;
      case 'right-attach-screen': attachSideShell('screen'); return true;
      case 'right-approve': answerSideShellAsk(true); return true;
      case 'right-reject': answerSideShellAsk(false); return true;
      case 'right-follow': {
        if (!rightVisible()) { note = 'Side panel is not shown — ctrl+b e'; render(); return true; }
        rightWhere = ''; syncRightWhere();
        const said = rightViews.current()?.follow?.() ?? '';
        if (said) note = said;
        render(); return true;
      }
      default: return false;
    }
  };

  const act = (action: KeyAction, n?: number): void => {
    if (viewAction(action)) return;
    note = '';
    if (dropdown && action !== 'toggle-sidebar') dropdown = false;
    const row = current();
    if (selectedEmpty && action === 'next-workspace') { nextWorkspace(); return; }
    if (selectedEmpty && ['next', 'previous'].includes(action)) { select(everyRow()[0]?.pane); return; }
    if (selectedEmpty && !['detach', 'toggle-sidebar', 'new', 'new-chat', 'new-workspace', 'close-workspace', 'toggle-agents-order', 'expand-all', 'collapse-all', 'toggle-active', 'tile'].includes(action)) { note = '빈 작업공간에는 pane이 없습니다'; render(); return; }
    switch (action) {
      case 'split-right': case 'split-down': {
        const target = splitFocus ?? selected;
        if (target) void splitPane(target, action === 'split-right' ? 'right' : 'down');
        else { note = 'Select a tab to split'; render(); }
        return;
      }
      case 'detach': finish(0, ''); return;
      case 'tile': enterTile(); return;
      case 'next': move(1); return;
      case 'previous': move(-1); return;
      case 'next-workspace': nextTab(); return;
      case 'goto': { const tabs = spaceTabs(); if (n !== undefined && tabs[n - 1]) select(tabs[n - 1]!.pane); return; }
      case 'toggle-sidebar': if (narrow()) { if (dropdown) { dropdown = false; render(); } else openDropdown(); return; } sidebarOpen = !sidebarOpen; remember(); attached?.resize(paneSize().cols, paneSize().rows); pushRemoteSize(); render(); return;
      case 'toggle-agents-order': agentsGrouped = !agentsGrouped; render(); return;   // ELS-AGENTS-GROUPED-TOGGLE-FU: the panel flips, nothing else moves
      case 'new-chat': steerCapsuleTarget = undefined; void create(localCreationTarget(), { command: deps.chatCommand, title: 'elanous' }); return;
      case 'rename-tab': steerCapsuleTarget = undefined; if (row && !row.remote && row.tabId) { renameTarget = row.tabId; newTab.openPrompt(); } else { note = 'Select a local tab to rename'; render(); } return;
      case 'new': renameTarget = undefined; steerCapsuleTarget = undefined; if (!row?.remote && !selectedEmptySpace()?.remote) newTab.openPrompt(); else void create(undefined); return;   // ELS-NEW-TAB-NAME-WIDGET: the name prompt first; Enter on an empty name = the default tab
      case 'capsule-steer': {
        if (!row?.capsuleWorkerId) { note = 'Select a capsule spectator tab to steer'; render(); return; }
        renameTarget = undefined;
        steerCapsuleTarget = { workerId: row.capsuleWorkerId, pane: row.pane };
        newTab.openPrompt();
        return;
      }
      case 'capsule-promote': {
        if (!row?.capsuleWorkerId) { note = 'Select a capsule spectator tab to promote'; render(); return; }
        void deps.request({ op: 'capsule', action: 'promote', workerId: row.capsuleWorkerId, pane: row.pane }).then(async (answer) => {
          if (finished) return;
          if (answer.exitCode !== 0) { note = answer.message; render(); return; }
          let promotedPane: string | undefined;
          try { promotedPane = (JSON.parse(answer.message) as { pane?: string }).pane; } catch { /* ignore */ }
          note = `Promoted ${row.capsuleWorkerId} to hand tab`;
          await refresh(true, promotedPane);
          if (promotedPane) select(promotedPane);
        }, () => { if (!finished) { note = 'Promote failed'; render(); } });
        return;
      }
      case 'new-workspace': void create(freshWorkspaceName()); return;
      case 'move-tab': {
        if (!row || row.remote) { note = 'Only local tabs can be moved'; render(); return; }
        let tab: string | undefined;
        try { tab = (JSON.parse(lsAnswer) as { panes?: { pane: string; tab: string }[] }).panes?.find(p => p.pane === row.pane)?.tab; } catch { /* stale listing */ }
        if (!tab) { note = 'Cannot identify selected tab'; render(); return; }
        const spaces = [...rows.map(r => ({ id: r.wsId, name: r.workspace })), ...emptyCoordinatorSpaces(lsAnswer, rows).map(s => ({ id: s.wsId, name: s.name }))];
        const destinations = [...new Map(spaces.filter(s => s.id !== row.wsId).map(s => [s.id, s])).values()];
        if (!destinations.length) { note = 'No other local spaces'; render(); return; }
        movePicker = { picker: createMoveTabPicker(destinations), tab }; render(); return;
      }
      case 'close': if (row?.remote) { note = `⇄${row.remote} pane 은 여기서 닫을 수 없음 (그 호스트에서)`; render(); return; } if (row) { confirm = { what: 'close', target: row.pane, prompt: `pane «${row.title}» 닫기?` }; render(); } return;
      case 'close-workspace': {
        const empty = selectedEmptySpace();
        const remote = empty?.remote ?? row?.remote;
        if (remote) { note = `⇄${remote} 작업공간은 여기서 닫을 수 없음 (그 호스트에서)`; render(); return; }
        const target = empty?.wsId ?? row?.wsId;
        if (target) { confirm = { what: 'close-workspace', target, prompt: `작업공간 «${empty?.name ?? row?.workspace}» 와 그 안의 pane 모두 닫기?` }; render(); }
        return;
      }
      case 'scroll-up': scrollPane(Math.max(1, deps.size().rows - 4)); return;
      case 'scroll-down': scrollPane(-Math.max(1, deps.size().rows - 4)); return;
      case 'list-page-up': scrollList((listScroll?.start ?? 0) - Math.max(1, (listScroll?.room ?? 1) - 1)); return;
      case 'list-page-down': scrollList((listScroll?.start ?? 0) + Math.max(1, (listScroll?.room ?? 1) - 1)); return;
      case 'list-home': scrollList(0); return;
      case 'list-end': scrollList(listScroll ? listScroll.total - listScroll.room : 0); return;
      case 'expand-all': foldEvery(false); return;
      case 'collapse-all': foldEvery(true); return;
      case 'toggle-active': toggleActive(); return;
      // ELS-SIDE-WORKER-GROUPS: on a worker row the key folds its parent group (default folded), like a space group.
      case 'toggle-group': { if (row && isSideWorkerRow(row)) { const key = workerGroupKey(row.capsuleGroup ?? ''); const head = listMarks.heads.find((one) => one.ws === key); foldGroup(key, !(head?.folded ?? groupFolds.get(key) ?? WORKER_GROUP_FOLDED_BY_DEFAULT)); return; } const ws = row ? logicalSpaceRows(everyRow()).find((one) => one.pane === row.pane)?.wsId ?? row.wsId : undefined; if (ws) { const head = listMarks.heads.find((one) => one.ws === ws); foldGroup(ws, !(head?.folded ?? groupFolds.get(ws) ?? false)); } return; }
      case 'tabs-left': scrollTabs(-1); return;
      case 'tabs-right': scrollTabs(1); return;
    }
  };

  /** ELS-EXIT-BG-BUTTONS ✕ 종료: close this space's panes and leave the view; something running in it → ask first (y). */
  const quitSpace = (): void => {
    const row = current();
    const empty = selectedEmptySpace();
    const remote = empty?.remote ?? row?.remote;
    if (remote) { note = `⇄${remote} space cannot be closed here — use ⏏ Background to leave`; render(); return; }
    const target = empty?.wsId ?? row?.wsId;
    if (!target) { finish(0, ''); return; }
    const running = rows.filter((one) => one.wsId === target && (one.state === 'working' || one.state === 'blocked')).length;
    if (running > 0) { confirm = { what: 'quit', target, prompt: `⚠ ${running} running — quit?` }; render(); return; }
    void deps.request({ op: 'close-workspace', ws: target, confirmed: true }).then(() => finish(0, ''));
  };

  const settle = async (pending: Confirm): Promise<void> => {
    if (pending.what === 'quit') { await deps.request({ op: 'close-workspace', ws: pending.target, confirmed: true }); finish(0, ''); return; }
    const answer = await deps.request(pending.what === 'close' ? { op: 'close', pane: pending.target, confirmed: true } : { op: 'close-workspace', ws: pending.target, confirmed: true });
    if (finished) return;
    if (answer.exitCode !== 0) note = answer.message;
    await refresh();
  };

  let wasSavingAtInput = false;
  const routeInput = (text: string): void => {
      if (finished) return;
      if (wasSavingAtInput && !newTab.isSaving()) router.resetPrefix();
      router.feed(text, () => newTab.isOpen() && !newTab.isSaving(), (event) => {
        if (finished) return;
        inputSource = event.kind === 'mouse' ? 'mouse' : 'key';
        if (event.kind === 'paste-incomplete') { note = 'Paste incomplete; waiting for end or reconnect ELS'; render(); return; }
        if (event.kind === 'paste-discarded') { note = 'Paste discarded; please retry'; render(); return; }
        if (movePicker) {
          if (event.kind === 'input') {
            const pending = movePicker;
            const result = pending.picker.feed(event.bytes);
            if (result.kind === 'cancel') movePicker = undefined;
            if (result.kind === 'select') {
              const tab = pending.tab; movePicker = undefined;
              void deps.request({ op: 'move-tab', tab, ws: result.id }).then(async answer => {
                note = answer.exitCode === 0 ? 'Tab moved' : answer.message.includes('OP authority required') ? 'Cannot move tab: OP coordinator authority required' : answer.message;
                await refresh();
              }, () => { note = 'Move failed; check the tab before retrying'; render(); });
            }
            render();
          }
          return;
        }
        if (voice.isOpen()) { if (event.kind === 'input') void voice.feed(event.bytes); return; }
        if (newTab.isOpen()) {                                     // keys (and clicks) belong to the prompt: nothing reaches the pane
          if (newTab.isSaving() && event.kind === 'action' && event.action === 'detach') { finish(0, ''); return; }
          if (event.kind === 'input') newTab.feed(event.bytes);
          else if (event.kind === 'mouse') { if (event.report.release) pressConsumed = false; else pressConsumed = (event.report.button & 0x40) === 0; }
          return;
        }
        // ELS-QUIT-CLICK (대표 11-26): the release of the ✕ click that raised this confirm (or any mouse report) must not count
        // as «any other key» — it cancelled the prompt in the same instant, so clicking ✕ Quit with something running did nothing.
        if (confirm && event.kind === 'mouse') { if (event.report.release) pressConsumed = false; else pressConsumed = (event.report.button & 0x40) === 0; return; }
        if (confirm) {
          const pending = confirm;
          confirm = undefined;
          if (event.kind === 'input' && event.bytes[0] === 'y') void settle(pending);
          else { note = '취소'; render(); }
          return;
        }
        if (dropdown && event.kind === 'input') { dropdownKey(event.bytes); return; }
        if (paneMenu && event.kind === 'input') {                  // ELS-RIGHTCLICK-SPLIT: the menu owns the keys while open
          const menu = paneMenu;
          let state = menu.state;
          for (const key of splitKeys(event.bytes)) {               // one read may hold several keys («jj» · ↓↓)
            const answer = paneMenuKey(state, key);
            state = answer.state;
            if (answer.close) { paneMenu = undefined; if (answer.pick) pickMenu(menu, answer.pick); else render(); return; }
          }
          paneMenu = { ...menu, state };
          render();
          return;
        }
        if (layerMoving && event.kind === 'input') { layerMoveKeys(event.bytes); return; }   // ELS-POPUP-MOVE: ctrl+b r mode
        let input = event;                                              // ELS-ZAXIS S2: the focus stack's top layer first
        if (event.kind === 'input') {
          const rest = overlayKey(event.bytes);
          if (rest !== undefined) { if (!rest) return; input = { ...event, bytes: rest }; }
        }
        // ELS-RIGHT-SIDETAB: tmux repeat — right after ctrl+b < or >, more < > (alone) keep moving the border.
        if (input.kind === 'input' && Date.now() < rightRepeatUntil && /^[<>]+$/.test(input.bytes)) { for (const one of input.bytes) resizeRight((one === '<' ? 1 : -1) * (rightPolicy?.resizeStepCols ?? 0)); return; }
        if (input.kind === 'input') rightRepeatUntil = 0;
        if (input.kind === 'input' && rightFocus && rightVisible()) { rightKey(input.bytes); return; }
        if (event.kind === 'mouse') handleMouse(event.report);
        else if (event.kind === 'input') {
          const cur = current();
          const rawBytes = input.kind === 'input' ? input.bytes : event.bytes;
          if (splitFocus && splitPanes.input(splitFocus, rawBytes)) { /* ELS-RIGHTCLICK-SPLIT: the focused split-off shell */ }
          else if (cur?.remote) { note = `⇄${cur.remote} pane 은 읽기 전용 — 입력은 els do ${cur.pane} <글>`; render(); }
          else if (cur?.capsuleWorkerId) {
            if (rawBytes === '\r' || rawBytes === '\n') {
              renameTarget = undefined;
              steerCapsuleTarget = { workerId: cur.capsuleWorkerId, pane: cur.pane };
              newTab.openPrompt();
            } else {
              note = 'Read-only spectator — Enter or ctrl+b S to steer · ctrl+b P promote';
              render();
            }
          } else if (attached) attached.input(rawBytes);
          else if (awaitingServer && selected) { inputHold.push(rawBytes); note = reconnectNote(); render(); }   // ELS-CLIENT-RECONNECT: held for the same pane
        }
        else if (event.kind === 'action') { if (!termAction(event.action)) act(event.action, event.n); }
        else { note = `ctrl+b ${event.key}: no such key`; render(); }   // every key is a row of key-bindings.ts (the hint after it says ? shortcuts)
      }, !newTab.isOpen() && !movePicker && !dropdown && !confirm && !voice.isOpen() && !overlayFocused() && !(rightFocus && rightViews.currentId() !== 'shell'));
      wasSavingAtInput = newTab.isSaving();
  };

  // Terminal reads can split ESC from the rest of a key or SGR mouse report.
  // Delay a bare Escape briefly only while the modal owns input; completed
  // sequences go through the ordinary router, including mouse ownership.
  const frameModalInput = (text: string): void => {
    let remaining = text;
    if (!newTab.isOpen() && !movePicker && (escapePending || discardEscapeSuffix)) {
      if (escapeTimer) clearTimeout(escapeTimer);
      escapeTimer = undefined;
      escapePending = '';
      discardEscapeSuffix = false;
    }
    while (remaining) {
      if (discardEscapeSuffix) {
        // A fresh Escape lets the user abandon an incomplete sequence.
        if (remaining[0] === '\u001b') { discardEscapeSuffix = false; continue; }
        const end = remaining.search(/[@-~]/);
        if (end < 0) return;
        remaining = remaining.slice(end + 1);
        discardEscapeSuffix = false;
        continue;
      }
      if (!escapePending) {
        const at = remaining.indexOf('\u001b');
        if (at < 0) { routeInput(remaining); return; }
        if (at > 0) { routeInput(remaining.slice(0, at)); remaining = remaining.slice(at); }
        if (!newTab.isOpen() && !movePicker) { routeInput(remaining); return; }
        escapePending = '\u001b';
        remaining = remaining.slice(1);
      }
      if (escapeTimer) { clearTimeout(escapeTimer); escapeTimer = undefined; }
      if (escapePending === '\u001b' && remaining && remaining[0] !== '[' && remaining[0] !== 'O') {
        escapePending = ''; routeInput('\u001b');
        // The entire terminal read belonged to the modal at cancellation.
        if (!newTab.isOpen() && !movePicker) return;
        remaining = remaining.slice(1);
        continue;
      }
      while (remaining && escapePending.length < 128) {
        const char = remaining[0]!; remaining = remaining.slice(1); escapePending += char;
        if (escapePending.length >= 3 && /[@-~]/.test(char)) {
          const sequence = escapePending; escapePending = ''; routeInput(sequence); break;
        }
      }
      if (escapePending.length >= 128) { escapePending = ''; discardEscapeSuffix = true; }
      if (escapePending) {
        const captured = escapePending;
        escapeTimer = setTimeout(() => {
          escapeTimer = undefined;
          if (escapePending !== captured) return;
          escapePending = '';
          if (captured === '\u001b' && (newTab.isOpen() || movePicker) && !finished) routeInput(captured);
          else if (captured !== '\u001b' && (newTab.isOpen() || movePicker) && !finished) discardEscapeSuffix = true;
        // Legacy terminals cannot distinguish a lone Esc from an arbitrarily delayed sequence.
        // Give ordinary transport/scheduling jitter 40ms; longer gaps can still be misclassified.
        }, captured === '\u001b' ? 40 : 250);
        return;
      }
    }
  };

  const maybeRelaunch = async (): Promise<void> => {
    const config = deps.relaunch;
    const sha = staleSha;
    const now = deps.now ?? Date.now;
    const idle = (): boolean => !finished && !awaitingServer && !reconnectGate.isAway() &&
      // newTab also owns the rename and capsule-steer editors; their targets may outlive cancellation.
      !router.hasPendingInput() && !newTab.isOpen() && !paneMenu && !movePicker && !confirm && !escapePending &&
      !voice.isOpen() && !layerMoving && !dividerDrag && !rightDrag && !rightSel &&
      now() - Math.max(lastInputAt, staleSince) >= (config?.idleMs ?? Infinity);
    if (!config || !sha || !idle() || checkingInstall || now() < nextInstallCheck) return;
    checkingInstall = true;
    try {
      const ready = await config.prepare(sha);
      if (!ready || staleSha !== sha || !idle()) return;
      log('client-relaunch', { sha, pane: selected, workspace: selectedEmpty });
      finish(0, '', {
        pane: selected, emptyWorkspace: selectedEmpty, splitPane: splitFocus, back: restoreBack || scroll,
        sidebar: sidebarOpen, remote: Boolean(current()?.remote || selectedEmptySpace()?.remote),
        ...(rightOpen ? { right: { view: rightViews.currentId(), cols: rightWant, focused: rightFocus } } : {}),
        ...(tileMode ? { tile: { level: tileLevel, workspace: tileWs, page: tilePage, focus: tileFocus, active: tileActiveOnly, remote: tileIncludeRemote } } : {}),
      });
    } finally {
      checkingInstall = false;
      nextInstallCheck = now() + config.idleMs;
    }
  };

  const pasteTarget = (): string | undefined => {
    if (finished || tileMode || movePicker || voice.isOpen() || newTab.isOpen() || confirm || dropdown || paneMenu || layerMoving || awaitingServer) return undefined;
    if (overlayFocused()) { const top = focusTop(overlay, overlayWs()); return termFocused() && top.kind === 'layer' ? `popup:${top.layer.id}` : undefined; }
    if (rightFocus && rightVisible()) return rightViews.currentId() === 'shell' ? `right:${sideShellKey()}` : undefined;
    if (splitFocus) return `split:${splitFocus}`;
    const row = current();
    return row && !row.remote && !row.capsuleWorkerId && attached ? `pane:${row.pane}` : undefined;
  };

  return {
    done,
    pasteTarget,
    pastePath(target, path) {
      if (pasteTarget() !== target) { if (!finished) { note = `Picture not pasted, kept at ${path}`; render(); } return 'moved'; }
      if (router.hasPendingInput() || escapePending) return 'wait';
      lastInputAt = (deps.now ?? Date.now)();
      routeInput(`\u001b[200~${path}\u001b[201~`);
      return 'pasted';
    },
    async start(pane) {
      try {
        const myWorkspaces = (): string[] => [...new Set(rows.flatMap((row) => [row.workspace, row.wsId]))];
        let stageBaseline = false;
        timer = deps.setInterval(() => {
          remoteTicks += 1;                                        // ELS-REMOTE-LS-TOLERANCE: the other hosts on their own, slower cadence
          if (remoteTicks % (deps.remote?.tolerance?.pollEveryTicks ?? 1) === 0) void refreshRemote();
          if (deps.stageWatch && !finished && stageBaseline) {
            let run: ReturnType<NonNullable<AttachAppDeps['stageWatch']>>;
            try { run = deps.stageWatch(myWorkspaces()); } catch { run = undefined; }
            if (run && run.key !== stageWatchKey && rows.some((row) => row.workspace === run!.ws || row.wsId === run!.ws)) {
              stageWatchKey = run.key;
              stageCfg = { readFeed: run.readFeed };
              stageFeed = undefined; stageSpot = undefined; tileFirstSeen.clear();
              tileWs = run.ws; tileLevel = 'space'; tilePage = 0; tileFocus = 0;
              if (tileMode) { tileScreens.clear(); renderTile(); } else enterTile();
            }
          }
          if (reconnectGate.isAway() && !reconnectGate.due()) return;   // ELS-CLIENT-RECONNECT: the server is away — wait out this backoff step
          refresh().then(async (listed) => {
            if (listed) await maybeRelaunch();
            if (listed && !finished && !selected && !selectedEmpty && rows.length === 0 && !automaticCreateAttempted) {
              automaticCreateAttempted = true;
              await create(undefined, undefined, true);
            }
          }).catch((error: unknown) => finish(1, `els: ${error instanceof Error ? error.message : String(error)}`));
        }, deps.pollMs);
        // ELS-ZAXIS S2: the overlay stack arrives by push; a stack is applied only when its rev differs (replays are no-ops).
        // The last applied SERVER rev is kept apart from the local copy: optimistic local edits (Esc, key updates) bump the
        // local rev too, and must never make a newer server push look like a replay.
        overlayWatch = deps.overlays?.watch((stack) => {
          if (finished || stack.rev === overlayServerRev) return;
          overlayServerRev = stack.rev;
          const previous = overlaysForViewer(allViewerOverlays, deps.overlays?.viewerId);
          allViewerOverlays = stack;
          const visible = overlaysForViewer(stack, deps.overlays?.viewerId);
          const target = focusTop(visible, overlayWs());
          const request = target.kind === 'layer' && target.layer.kind === 'term'
            ? (target.layer.props as { cliFocus?: { generation: number }; pane?: string } | undefined) : undefined;
          const generation = request?.cliFocus?.generation;
          const previousLayer = target.kind === 'layer' ? previous.layers.find(layer => layer.id === target.layer.id) : undefined;
          const earlier = (previousLayer?.props as { cliFocus?: { generation: number } } | undefined)?.cliFocus?.generation;
          const cliFocus = generation !== undefined && generation !== earlier;
          const oldTop = focusTop(overlay, overlayWs());
          const typingWindow = cliFocus ? popupLayoutPolicy().otherPopupInputIdleMs : undefined;
          if (cliFocus && target.kind === 'layer') {
            const protect = !baseFocus && oldTop.kind === 'layer' && oldTop.layer.id !== target.layer.id
              && popupTyping?.id === oldTop.layer.id && typingWindow !== undefined && now() - popupTyping.at < typingWindow
              && visible.layers.some(layer => layer.id === oldTop.layer.id && shownIn(layer, overlayWs()));
            setDeferredPopup(protect ? { target: target.layer.id, owner: oldTop.layer.id } : undefined);
            if (!protect) baseFocus = false;
            if (request?.pane && !popupRows.some(row => row.pane === request.pane)) void refresh(true);
          } else if (visible.focus.at(-1) !== previous.focus.at(-1)) {
            setDeferredPopup(undefined);
            baseFocus = false;
          }
          if (deferredPopup && !visible.layers.some(layer => layer.id === deferredPopup?.owner && shownIn(layer, overlayWs()))) {
            // Closing the typing popup gives the keys back to the base. The prepared popup is still selectable.
            setDeferredPopup(undefined);
            baseFocus = true;
          }
          for (const id of submittedPopupFocus.keys()) if (!visible.layers.some(layer => layer.id === id)) submittedPopupFocus.delete(id);
          overlay = deferredPopup ? focusLayer(visible, deferredPopup.owner) : visible;
          render();
        }, side);   // A2: only this viewer's newly focused layer takes the keys back
        if (resume?.remote && deps.remote) await refreshRemote();
        await refresh(false, resume?.pane ?? pane);
        const savedTile = resume?.tile;
        const savedRight = resume?.right;
        const resumed = resume !== undefined;
        resume = undefined;
        // A run already active when this window opened is not «new»: remember it once the workspaces are listed.
        if (deps.stageWatch) { try { stageWatchKey = deps.stageWatch(myWorkspaces())?.key; } catch { /* no runs dir */ } }
        stageBaseline = true;
        void refreshRemote();                                      // the other hosts join the list when they answer
        if (finished) return;
        if (!resumed && pane) select(pane);
        if (savedRight && rightPolicy) {
          rightWant = resizedWant(savedRight.cols, 0, rightPolicy);
          rightOpen = true;
          rightFocus = savedRight.focused && rightVisible();
          if (rightFocus) rightViews.current()?.focus?.();
          relayout();
        }
        if (savedTile) {
          tileLevel = savedTile.level; tileWs = savedTile.workspace;
          tileActiveOnly = savedTile.active; tileIncludeRemote = savedTile.remote;
          enterTile();
          tilePage = savedTile.page; tileFocus = savedTile.focus;
          renderTile();
          return;
        }
        if (deps.tile && !resumed) { enterTile(); return; }
        if (pane) { /* attached above */ }
        else if (rows.length === 0 && !selectedEmpty && !automaticCreateAttempted) {
          automaticCreateAttempted = true;
          await create(undefined, undefined, true);             // an empty server opens with one shell, like herdr's first workspace
        }
      } catch (error) { finish(1, `els: ${error instanceof Error ? error.message : String(error)}`); }
    },
    key(text) {
      if (finished) return;
      lastInputAt = (deps.now ?? Date.now)();
      if (tileMode) { tileKey(text); return; }
      frameModalInput(text);
    },
    resized() { const size = paneSize(); attached?.resize(size.cols, size.rows); pushRemoteSize(); render(); },
  };
}
