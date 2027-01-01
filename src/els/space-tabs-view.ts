import { isUpdateHelperPane } from '../seat/update-helper-pane.js';
// els client · ELS-ONE-SPACE (decision 11-18 «사이드탭 제품 분리»: the side panel is els's, not eln's) — herdr's layout as two
// pure parts the attach app draws:
//   • the folded space list (left): a «spaces» head, one line per workspace — the most urgent status dot inside it and the
//     UPPERCASE name (the selected one reverse video, its path on the line under it) — and «new · menu» last; no pane
//     lines, no category headings, no pane count;
//   • the tab row (top of the centre): the selected workspace's panes as «title [glyph]» tabs, ‹ › when they do not
//     fit, no row at all when the workspace has no panes.
// Input = the `els ls` rows (attach-view parsePaneRows) plus each pane's command, for the emoji. Plain text: colour and
// reverse video are the composer's (attach-view). Nothing here imports eln.

import { clipCells, fitCells, UNREACHABLE_MARK, wordOfState, type PaneRow } from './attach-view.js';
import { STATUS, type StatusWord } from './status-vocab.js';
import { seatMarks, type SeatMarkInput } from './seat-marks.js';
import { readMasterTabsPolicy } from './master-tabs.js';
import { agentEntry, remoteMark } from './agent-entry.js';
import { heartbeatRow, isLoopTabTitle, isOrganTabRow, loopFoldKey, loopsFoldedByDefault, loopsSubHead, type LoopFacts } from './loop-agents.js';
import { CEO_CROWN_BADGE, formatCeoWaitingAge } from './ceo-badge-failover.js';
import { WORKER_GROUP_FOLDED_BY_DEFAULT, WORKER_SECTION_KEY, workerGroupKey, workerGroupName, workerGroupSummaryParts, workerSectionSummary } from './side-workers.js';
import { liveParentPane, PARENT_GONE, type ElsGhost, type ParentSubagentGroup, type SubagentStatusColor, type SubagentUxProjection } from '../nexus/worker-registry/subagent-ux.js';
import { isOpFaceSeat } from '../seat/director-seat.js';

export interface LoopViewTabRender {
  readonly id: string;
  readonly visible: boolean;
  render(): void;
}

/** LOOP-VIEW-TAB-CPU-1: hidden loop-view tabs stay subscribed but never render; only the visible tab updates. */
export function renderLoopViewTabs(tabs: readonly LoopViewTabRender[]): { readonly visible: readonly string[]; readonly hidden: readonly string[] } {
  const visible: string[] = [];
  const hidden: string[] = [];
  for (const tab of tabs) {
    if (!tab.visible) { hidden.push(tab.id); continue; }
    tab.render();
    visible.push(tab.id);
  }
  return { visible, hidden };
}

export interface SpaceTabRow extends PaneRow {
  readonly command?: readonly string[];
  /** ELS-PANE-AGENT-DETECT: the agent running in the pane's foreground now (eln · codex · claude · grok) — the tab's name. */
  readonly agent?: string;
  /** ELS-TAB-STATE-BADGE: the server's stall verdict for the pane (a working pane with no event for the window). */
  readonly stalled?: boolean;
  readonly capsuleGhost?: ElsGhost | null;
  /** ELS-SIDEBAR-HUMAN-FIRST: the group's display label from the server (the parent's goal · «OP 서브에이전트» · a short id) — replaces the raw hex id. */
  readonly capsuleGroupLabel?: string;
  readonly liveParentProcess?: boolean;
  /** ELS-POD-TAB: the pane's physical place from the ls answer ({ host, runtime }); a pod runtime draws the tab badge. */
  readonly place?: { readonly host?: string; readonly runtime: 'process' | 'pod' };
  /** ELS-AGENTS-HIDE-SHELL: the server says the pane runs a bare shell now (kind «shell», or a shell command with no agent in front). */
  readonly bareShell?: boolean;
  /** DEMO-PANE-EXIT-VISIBLE: why an exited pane ended (server ls `exit`): «exit 3» and the last screen line. */
  readonly exit?: { readonly reason: string; readonly last?: string };
  /** ELS-PANE-LABEL-MODEL-FIRST: the model the pane's eln reported (agent-event meta) and the server's last real event time. */
  readonly model?: string;
  readonly lastEventAtMs?: number;
  /** ELS-CEO-BADGE-FAILOVER: active unanswered CEO message assigned to this tab (OP on arrival, or RES on failover). */
  readonly ceoBadge?: boolean;
  /** SUBAGENT-WORKING-UX: non-zero while running subagents under this parent so waiting parents stay Active. */
  readonly subagentWip?: number;
}

const STALL_MARK = '⏸';
/** ELS-POD-TAB: the explicit place.runtime=pod badge. The 📦 emoji stays WHAT the pane runs (kubectl); «[pod]» marks WHERE — a pod place under the host. */
const POD_BADGE = '[pod]';

/** `els ls` rows with each pane's command (for its emoji); same order and the same skips as parsePaneRows. */
export function withCommands(rows: readonly PaneRow[], listJson: string): SpaceTabRow[] {
  let listed: { panes?: unknown; capsules?: unknown } | undefined;
  try { listed = JSON.parse(listJson); } catch { /* no metadata */ }
  const panes = listed?.panes;
  const ghosts = new Map<string, ElsGhost | null>();
  if (Array.isArray(listed?.capsules)) {
    for (const cap of listed.capsules) {
      if (typeof cap?.workerId === 'string' && (cap.ghost === 'stalled' || cap.ghost === 'hidden' || cap.ghost === null)) {
        ghosts.set(cap.workerId, cap.ghost);
      }
    }
  }
  const liveParents = new Set<string>();
  const commands = new Map<string, readonly string[]>();
  const agents = new Map<string, string>();
  const stalled = new Set<string>();
  const places = new Map<string, { host?: string; runtime: 'process' | 'pod' }>();
  const bareShells = new Set<string>();
  const exits = new Map<string, { reason: string; last?: string }>();
  const facts = new Map<string, { model?: string; lastEventAtMs?: number }>();
  if (Array.isArray(panes)) {
    for (const raw of panes) {
      const row = raw as { pane?: unknown; command?: unknown; kind?: unknown; fgCommand?: unknown; stalled?: unknown; place?: unknown };
      if (!raw || typeof row.pane !== 'string') continue;
      if (liveParentPane(raw)) liveParents.add(row.pane);
      if (row.stalled === true) stalled.add(row.pane);
      const exit = (raw as { exit?: { reason?: unknown; tail?: unknown } }).exit;
      if (exit && typeof exit.reason === 'string') {
        const tail = Array.isArray(exit.tail) ? exit.tail.filter((line): line is string => typeof line === 'string') : [];
        exits.set(row.pane, { reason: exit.reason, ...(tail.length ? { last: tail[tail.length - 1]! } : {}) });
      }
      const extra = raw as { model?: unknown; lastEventAtMs?: unknown };
      facts.set(row.pane, { ...(typeof extra.model === 'string' && extra.model ? { model: extra.model } : {}), ...(typeof extra.lastEventAtMs === 'number' && Number.isFinite(extra.lastEventAtMs) ? { lastEventAtMs: extra.lastEventAtMs } : {}) });
      // ELS-POD-TAB: the server's place rides the same lane as command/stalled — validated, then passed through.
      const place = row.place as { host?: unknown; runtime?: unknown } | undefined;
      const runtime = place?.runtime === 'pod' ? 'pod' as const : place?.runtime === 'process' ? 'process' as const : undefined;
      if (place && runtime) places.set(row.pane, { ...(typeof place.host === 'string' ? { host: place.host } : {}), runtime });
      if (Array.isArray(row.command)) commands.set(row.pane, row.command.map(String));
      // ELS-PANE-AGENT-DETECT: an agent in the foreground now decides the emoji and the name; a shell (again) or any
      // other program keeps the pane's own.
      if (typeof row.kind === 'string' && AGENT_KINDS.has(row.kind) && Array.isArray(row.fgCommand)) {
        commands.set(row.pane, row.fgCommand.map(String));
        agents.set(row.pane, row.kind);
      } else if (row.kind === 'shell' || (row.kind === undefined && Array.isArray(row.command) && isShellCommand(row.command.map(String)))) {
        // ELS-AGENTS-HIDE-SHELL: an agent that exited leaves its tab at a plain prompt — kept in the tab bar, not an agent.
        bareShells.add(row.pane);
      }
    }
  }
  return rows.map((row) => {
    const capsuleGhost = row.capsuleWorkerId ? ghosts.get(row.capsuleWorkerId) : undefined;
    return { ...row, ...(capsuleGhost !== undefined ? { capsuleGhost } : {}), ...(liveParents.has(row.pane) && !row.remote ? { liveParentProcess: true } : {}), ...facts.get(row.pane), ...(bareShells.has(row.pane) ? { bareShell: true } : {}), ...(commands.has(row.pane) ? { command: commands.get(row.pane)! } : {}), ...(agents.has(row.pane) ? { agent: agents.get(row.pane)! } : {}), ...(stalled.has(row.pane) ? { stalled: true } : {}), ...(places.has(row.pane) ? { place: places.get(row.pane)! } : {}), ...(exits.has(row.pane) ? { exit: exits.get(row.pane)! } : {}) };
  });
}

const AGENT_KINDS = new Set(['eln', 'codex', 'claude', 'grok']);
// decision 11-18 emoji set: 💬 chat ⌨️ shell 🤖 agent 🛠 harness 📦 pod 🌐 remote.
const SHELLS = new Set(['sh', 'bash', 'zsh', 'fish', 'nu', 'pwsh']);
const AGENTS = new Set(['claude', 'codex', 'grok', 'gemini', 'opencode', 'aider']);
const CHATS = new Set(['eln', 'elanous', 'elanous.mjs']);
// 출처: #38438 review must[2] — runtime wrappers (bun/node/…) are skipped to expose the real executable; agent and
// chat names are matched against that executable only, never against arguments (ssh claude, kubectl exec <pod>…).
const WRAPPERS = new Set(['bun', 'bunx', 'node', 'npm', 'npx', 'pnpm', 'yarn', 'deno']);
const baseName = (part: string) => part.split('/').pop() ?? part;
const isShellCommand = (command: readonly string[]): boolean => {
  let at = 0;
  while (at + 1 < command.length && WRAPPERS.has(baseName(command[at]!))) at++;
  return command.length > 0 && SHELLS.has(baseName(command[at]!).replace(/^-/, ''));
};
/** ELS-AGENTS-HIDE-SHELL: a local pane with no agent that runs a bare shell or has exited — never an agents row of its own. Capsules stay visible. */
const isBareShell = (row: SpaceTabRow): boolean => !row.agent && !row.remote && !row.capsuleWorkerId && (row.bareShell === true || row.state === 'exited');
const EXITED_MARK = '⏹';

/**
 * ELS-AGENTS-HIDE-SHELL (OP 11-23 screenshot: «OP · eln» and «OP ✅ · shell» both under agents): the agents panel lists
 * agent panes only. A bare-shell pane is dropped; when its seat has no other pane left in the list, the seat gets one
 * «⏹ SEAT exited» row instead (one per seat, however many dead tabs it has). A shell pane without a seat shows nothing.
 */
export function agentPanelRows<T extends { readonly row: SpaceTabRow }>(entries: readonly T[], all: readonly SpaceTabRow[]): { readonly entry: T; readonly exited: boolean }[] {
  const liveSeats = new Set(all.filter((row) => row.seat && !isBareShell(row)).map((row) => `${row.remote ?? ''}|${row.seat}`));
  const exitedShown = new Set<string>();
  const out: { entry: T; exited: boolean }[] = [];
  for (const entry of entries) {
    if (!isBareShell(entry.row)) { out.push({ entry, exited: false }); continue; }
    const seat = entry.row.seat;
    if (!seat || [...liveSeats].some((key) => key.endsWith(`|${seat}`)) || exitedShown.has(seat)) continue;   // ELS-SIDE-REMOTE-GROUP: live on any host = no dead twin
    exitedShown.add(seat);
    out.push({ entry, exited: true });
  }
  return out;
}

/** The tab emoji, from what the pane runs: no command = a harness child, a shell, an agent CLI, or eln's chat. */
export function paneEmoji(row: SpaceTabRow): string {
  if ((row as { remote?: string }).remote) return '🌐';
  const command = row.command ?? [];
  if (command.length === 0) return '🛠';
  let at = 0;
  while (at + 1 < command.length && WRAPPERS.has(baseName(command[at]!))) at++;
  const exe = baseName(command[at]!);
  if (CHATS.has(exe)) return '💬';
  if (AGENTS.has(exe)) return '🤖';
  if (SHELLS.has(exe)) return '⌨️';
  if (exe === 'kubectl') return '📦';
  if (exe === 'ssh') return '🌐';
  return '⌨️';
}

export const markInput = (row: SpaceTabRow): SeatMarkInput =>
  ({ word: wordOfState(row.state), ...(row.seatState ? { seatState: row.seatState } : {}), ...(row.seatReason ? { seatReason: row.seatReason } : {}), ...(row.seatSource ? { seatSource: row.seatSource } : {}), ...(row.seatDetail ? { seatDetail: row.seatDetail } : {}), ...(row.unread ? { unread: row.unread } : {}) });
/** SIDETAB-TWO-MARKS: slot 1 (activity) glued to slot 2 (attention): «⚪✋», «⚪⏳», «🟢» — the unread «✉N» moved after the name. */
/** SIDETAB-POLISH-1126 (대표 11-26 11:2x «안 읽은 수는 이름 뒤»): the agents panel leads with the activity dot (and ✋/⏳), and the
 *  unread count «✉N» trails the name — «🟢 OP terra ✉123». Still a badge: a narrow row cuts the name first, never the count. */
/** Shared mark resolution so idle/done parents running active subagents render with active 🟢 marks on all els/Desktop views. */
export function effectiveSeatMarks(row: SpaceTabRow, subGroup?: ParentSubagentGroup): { readonly marks: ReturnType<typeof seatMarks>; readonly word: StatusWord } {
  const baseWord = wordOfState(row.state);
  const subagentRunning = (subGroup?.runningCount ?? 0) > 0 || (row.subagentWip ?? 0) > 0;
  const effectiveWord: StatusWord = subagentRunning && (baseWord === 'idle' || baseWord === 'done') ? 'working' : baseWord;
  const raw = markInput(row);
  const input = effectiveWord !== baseWord ? { ...raw, word: effectiveWord, seatState: 'WORKING' as const } : raw;
  return { marks: seatMarks(input), word: effectiveWord };
}

const leadMark = (row: SpaceTabRow, subGroup?: ParentSubagentGroup): string => {
  const { marks } = effectiveSeatMarks(row, subGroup);
  return `${marks.activity}${marks.attention.startsWith('✉') ? '' : marks.attention}`;
};
const unreadBadge = (row: SpaceTabRow): string => { const attention = seatMarks(markInput(row)).attention; return attention.startsWith('✉') ? ` ${attention}` : ''; };
/**
 * SIDETAB-POLISH-1126 (대표 11-26 «서브 조율자를 맨 위에 · 다른 색»): the space's own coordinator seat — the workspace
 * `coordinatorSeat` (row.spaceCoordinator from the server) or the seat named like the space (OP in OP · TC in TC · JUD in
 * JUDGE) — heads that space's list. A hand («TC-H-…») or a worker child is never the coordinator.
 */
export function isSpaceCoordinatorRow(row: SpaceTabRow, spaceName: string): boolean {
  if (row.parentPane) return false;
  if (row.spaceCoordinator) return true;
  const seat = (row.seat ?? '').toLocaleUpperCase(), name = spaceName.toLocaleUpperCase();
  if (!seat || !name || seat.includes('-')) return false;
  return seat === name || (Math.min(seat.length, name.length) >= 3 && (name.startsWith(seat) || seat.startsWith(name)));
}
/** The group header count of seats waiting on a person: « ✋2» (empty when none). */
const personCount = (panes: readonly SpaceTabRow[]): string => { const n = panes.filter((row) => !row.stale && seatMarks(markInput(row)).needsPerson).length; return n > 0 ? ` ✋${n}` : ''; };

const URGENCY: readonly StatusWord[] = ['failed', 'blocked', 'working', 'unknown', 'idle', 'done'];
/**
 * The stalled badge (ELS-TAB-STATE-BADGE), kept apart from markOf so it composes with the other precedence edits to it. Most urgent
 * state wins (WORKER-MIGRATION-PHASE1-1119): an unreachable space (every pane stale), then failed and blocked (approval wait) outrank
 * stalled, so a stalled pane never hides a failed or approval-waiting pane in the same space; stalled outranks plain working.
 */
const stalledMark = (rows: readonly (PaneRow & { readonly stalled?: boolean })[]): string | undefined => {
  if (!rows.some((row) => row.stalled) || rows.every((row) => row.stale)) return undefined;
  const words = rows.map((row) => wordOfState(row.state));
  return words.includes('failed') || words.includes('blocked') ? undefined : STALL_MARK;
};
const markOf = (rows: readonly PaneRow[]): string => {
  const stall = stalledMark(rows);
  if (stall) return stall;
  // ELS-REMOTE-MARKER: a space whose host is down (every pane stale) reads «✕», not its last live state.
  if (rows.length > 0 && rows.every((row) => row.stale)) return UNREACHABLE_MARK;
  const words = rows.map((row) => row.state === 'failed' ? 'failed' as const : wordOfState(row.state));
  return STATUS[URGENCY.find((word) => words.includes(word)) ?? 'done'].mark;
};

interface Space { readonly wsId: string; readonly name: string; readonly panes: readonly SpaceTabRow[] }
/** HND-ONE-SPACE: the id prefix of a space that exists on other hosts only (no local namesake) — `logical:HND`. */
export const LOGICAL_WS_PREFIX = 'logical:';
/**
 * HND-ONE-SPACE (대표 12-02 12:5x «HND 스페이스 안에 원격손 · 서버별로 스페이스가 나뉘어야 할 이유?»): the rows as the screen groups
 * them. A pane's PTY stays with its own host's els server (the address `host:ws/tab/pane` is unchanged — select, read, input and
 * close go by it), but its SPACE is the logical one: a remote row whose own space has a local namesake (msb1's HND → HQ's HND)
 * carries that local space's id and name; one with no local namesake shares `logical:<NAME>` with the same space of every other
 * host. The host is the row's badge («⇄host» / its display name), never a space of its own. Rows without a space name (herdr
 * panes, older origins) stay per host. Display only — the journal, the server and the federation listing are not touched.
 */
export function logicalSpaceRows<T extends PaneRow>(rows: readonly T[]): T[] {
  const local = new Map<string, { readonly wsId: string; readonly name: string }>();
  for (const row of rows) if (!row.remote && row.workspace && !local.has(row.workspace.toLocaleUpperCase())) local.set(row.workspace.toLocaleUpperCase(), { wsId: row.wsId, name: row.workspace });
  return rows.map((row) => {
    if (!row.remote || !row.remoteSpace) return row;
    const name = row.remoteSpace.toLocaleUpperCase();
    const home = local.get(name) ?? { wsId: `${LOGICAL_WS_PREFIX}${name}`, name };
    return home.wsId === row.wsId && home.name === row.workspace ? row : { ...row, wsId: home.wsId, workspace: home.name };
  });
}
/** HND-ONE-SPACE: the hosts of a space's panes, local first («local» for this host's own panes). */
export function spaceHosts(panes: readonly PaneRow[]): string[] {
  return [...new Set(panes.map((row) => row.remote ?? 'local'))].sort((a, b) => (a === 'local' ? -1 : b === 'local' ? 1 : 0));
}
const spacesOf = (rows: readonly SpaceTabRow[]): Space[] =>
  [...new Set(rows.map((row) => row.wsId))].map((wsId) => {
    const panes = rows.filter((row) => row.wsId === wsId);
    return { wsId, name: panes[0]!.workspace, panes };
  });

const selectedSpace = (rows: readonly SpaceTabRow[], selectedPane: string | undefined): string | undefined =>
  rows.find((row) => row.pane === selectedPane)?.wsId ?? rows[0]?.wsId;

export const SPACE_LIST_HEAD = ' spaces';
/** ELS-SIDEBAR-HERDR-CLEAN: the list's last line, herdr's «new · menu» (the word cells are the hit boxes). */
export const SPACE_LIST_END = ' new · menu';
/** parseRemoteRows gives herdr panes the workspace id `herdr:<ws>`. */
export const HERDR_WS_PREFIX = 'herdr:';

export interface SidebarBox { readonly y: number; readonly from: number; readonly to: number }
export interface SpaceListLayout {
  /** Exactly `height` lines of `width` cells. */
  readonly lines: string[];
  /** One per visible space name row: `y` = screen row (1-based; the first list line is row 1), `pane` = the space's first pane. */
  readonly spaces: readonly { readonly y: number; readonly ws: string; readonly pane: string }[];
  /** The words «new» and «menu» in the last line (columns zero-based, end exclusive); absent when the list is too short to show it. */
  readonly emptySpaces: readonly { readonly y: number; readonly ws: string }[];
  readonly newBox?: SidebarBox;
  readonly menuBox?: SidebarBox;
  /** ELS-SCROLL-MOUSE: present when the list overflows — the first shown item, the item count, the rows the items get,
   *  the scrollbar's column (1-based, the list's last cell) and the screen row of the first item row. */
  readonly scroll?: ListScroll;
  /** ELS-SIDE-SPLIT-SCROLL: present when the spaces exceed their region — that region's own small scroll (same fields). */
  readonly spacesScroll?: ListScroll;
  /** ELS-SIDE-SPLIT-SCROLL: the screen row the agents region starts at (split list only). */
  readonly agentsTop?: number;
  /** ELS-GROUP-FOLD-CONTROL: each «▾/▸ SPACE · n» agent-group head on screen (click toggles it) and whether it is folded now. */
  readonly groupHeads?: readonly { readonly y: number; readonly ws: string; readonly folded: boolean }[];
  /** ELS-GROUP-FOLD-CONTROL: the head line's «▾ all» (expand every group) and «▸ all» (collapse every group) words (columns zero-based, end exclusive). */
  readonly foldAll?: { readonly y: number; readonly expand: SidebarBox; readonly collapse: SidebarBox };
  /** ELS-ACTIVE-ONLY-FILTER: the agents head's «◉ Active · n» / «○ All · m» word (a click flips the filter). */
  readonly activeBox?: SidebarBox;
}
/** ELS-GROUP-FOLD-CONTROL: the person's own fold choice per agent group (wsId → true folded · false open). Auto-fold never overrides it. */
export type GroupFolds = ReadonlyMap<string, boolean>;
export const FOLD_ALL_WORDS = '▾ all ▸ all';
/** ELS-ACTIVE-ONLY-FILTER: a seat that is working, or needs a person (✋ · blocked · failed). Idle, done, offline and exited seats are not.
 *  ELS-REMOTE-LS-TOLERANCE (대표 12-01): a stale row (its host down) is judged by its last known state — it does not vanish from Active only. */
export function isActiveSeat(row: SpaceTabRow): boolean {
  if (row.exit) return false;
  if ((row.subagentWip ?? 0) > 0) return true;
  if (seatMarks(markInput(row)).needsPerson) return true;
  const word = wordOfState(row.state);
  if (row.capsuleWorkerId) return word !== 'done';
  return word === 'working' || word === 'blocked' || word === 'failed';
}

/** Stable identity for a locally or remotely listed pane. */
export const spaceTabKey = (row: Pick<SpaceTabRow, 'pane' | 'remote'>): string => row.remote ? `${row.remote}/${row.pane}` : row.pane;
/** ELS-SIDE-SPLIT-SCROLL: the «─» rule and the «○ All · n … grouped» head stay pinned between the two regions. */
export const PINNED_AGENT_ROWS = 2;
/** ELS-SIDE-SPLIT-SCROLL: the rows the spaces region and the agents region get, or undefined when the list is one region
 *  (no agents, or fewer than 8 rows — a strip that small keeps the single list). Spaces = all of them up to 40% of the rows. */
export function splitRooms(room: number, spaceCount: number): { readonly spaces: number; readonly agents: number } | undefined {
  if (spaceCount < 0 || room < 8) return undefined;
  const spaces = Math.min(spaceCount, Math.max(1, Math.floor(room * 0.4)));
  return { spaces, agents: room - spaces - PINNED_AGENT_ROWS };
}
export interface ListScroll { readonly start: number; readonly total: number; readonly room: number; readonly x: number; readonly y: number }

/** ELS-SCROLL-MOUSE: a thin scrollbar — track «│», thumb «┃» — for `room` rows showing [start, start+room) of `total`. */
export const SCROLL_TRACK = '│';
export const SCROLL_THUMB = '┃';
export function scrollbarCells(start: number, total: number, room: number): string[] {
  if (room <= 0) return [];
  if (total <= room) return Array.from({ length: room }, () => ' ');
  const size = Math.max(1, Math.round((room * room) / total));
  const span = total - room;
  const at = Math.min(room - size, Math.round((Math.min(span, Math.max(0, start)) * (room - size)) / span));
  return Array.from({ length: room }, (_, row) => row >= at && row < at + size ? SCROLL_THUMB : SCROLL_TRACK);
}
/** The first item a click on scrollbar row `row` (0-based inside the bar) scrolls to. */
export const scrollStartAt = (row: number, total: number, room: number): number =>
  total <= room ? 0 : Math.max(0, Math.min(total - room, Math.round((row * (total - room)) / Math.max(1, room - 1))));

/** The last `width` cells of `text`, led by «…» when it was cut (a path keeps its tail: the folder you are in). */
function tailCells(text: string, width: number): string {
  if (Bun.stringWidth(text) <= width) return text;
  const parts = [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text)].map((one) => one.segment);
  let used = 1;
  let out = '';
  for (let at = parts.length - 1; at >= 0; at--) {
    const cells = Bun.stringWidth(parts[at]!);
    if (used + cells > width) break;
    out = parts[at]! + out;
    used += cells;
  }
  return `…${out}`;
}
const headCells = (text: string, width: number): string => Bun.stringWidth(text) <= width ? text : `${clipCells(text, Math.max(0, width - 1))}…`;
const homePath = (cwd: string, home: string | undefined): string => home && (cwd === home || cwd.startsWith(`${home}/`)) ? `~${cwd.slice(home.length)}` : cwd;

/**
 * ELS-SIDEBAR-HERDR-CLEAN (decision 11-21 «워크스페이스 쪽이 왜 이리 지저분하죠»): herdr's list — a «spaces» head, one line per
 * workspace «● NAME» (the name UPPERCASE for display only, one status dot = the most urgent state inside it), the selected
 * space's path on one dim line under it (home as «~», cut by cells), «new · menu» pinned to the last line. No pane count.
 */
/** DEMO-FANOUT-LIVE-OP-SEAT: a worker child has done its task once it finished a turn and is not working again. */
export function workerDone(row: SpaceTabRow): boolean {
  return (row.turnsDone ?? 0) > 0 && wordOfState(row.state) !== 'working';
}

/** «done/total» of the worker children a pane opened (undefined when it opened none). */
export function workerProgress(pane: string, rows: readonly SpaceTabRow[]): { readonly done: number; readonly total: number } | undefined {
  const children = rows.filter((row) => row.parentPane === pane);
  return children.length ? { done: children.filter(workerDone).length, total: children.length } : undefined;
}

/** Each worker child right under its parent (journal order); a child whose parent is not listed stays where it was. */
export function nestWorkerChildren<T extends { readonly row: SpaceTabRow }>(entries: readonly T[]): T[] {
  const listed = new Set(entries.map((entry) => entry.row.pane));
  const childrenOf = new Map<string, T[]>();
  const top: T[] = [];
  for (const entry of entries) {
    const parent = entry.row.parentPane;
    if (parent && parent !== entry.row.pane && listed.has(parent)) childrenOf.set(parent, [...(childrenOf.get(parent) ?? []), entry]);
    else top.push(entry);
  }
  return top.flatMap((entry) => [entry, ...(childrenOf.get(entry.row.pane) ?? [])]);
}

/** SIDETAB-POLISH-1126: stable — the space's coordinator rows first, the rest in their rank order. */
export function coordinatorFirst<T extends { readonly row: SpaceTabRow }>(list: readonly T[], spaceName: string): T[] {
  // ELS-MASTER-TABS (대표 12-01): the master tabs (OP · CLAUDE-OP) head the group, then the space coordinator, then the rest.
  // OP-ELAN-VIEW (crown 12-09 12:1x): the organ view tab («OP» · `loop view op-organ`) heads its group, above the master tabs.
  const organ = list.filter((entry) => isOrganTabRow(entry.row));
  const master = list.filter((entry) => entry.row.master && !isOrganTabRow(entry.row));
  const rest = list.filter((entry) => !entry.row.master && !isOrganTabRow(entry.row));
  return [...organ, ...master, ...rest.filter((entry) => isSpaceCoordinatorRow(entry.row, spaceName)), ...rest.filter((entry) => !isSpaceCoordinatorRow(entry.row, spaceName))];
}

// Preserve established master/✋ priority; activity words share a rank so the row's position survives state changes.
function fixedSeatPriority<T extends { readonly row: SpaceTabRow }>(rows: readonly T[]): T[] {
  return rows.map((entry, index) => ({ entry, index, rank: isOrganTabRow(entry.row) ? -3 : entry.row.master ? -2 : seatMarks(markInput(entry.row)).needsPerson ? -1 : 0 }))
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map(({ entry }) => entry);
}

/** ELS-MASTER-TABS: the badge after a master tab's name (graphs/policies/els-master-tabs.yaml · plain text = the terminal theme's colours). */
export const masterBadge = (row: { readonly master?: boolean }): string => row.master ? readMasterTabsPolicy().badge : '';

export function layoutSpaceList(rows: readonly SpaceTabRow[], selectedPane: string | undefined, width: number, height: number, home?: string, ceoPendingRed = 0, emptyCoordinators: readonly { wsId: string; name: string; remote?: string; stale?: boolean }[] = [], selectedEmpty?: string, agentsOrder: 'grouped' | 'status' = 'grouped', actingSeat?: string, listTop?: number, groupFolds: GroupFolds = new Map(), activeOnly = false, spacesTop?: number, loopFacts: ReadonlyMap<string, LoopFacts> = new Map(), recentlyIdle: ReadonlySet<string> = new Set(), ceoOldestAgeMs?: number, subagentUx?: SubagentUxProjection): SpaceListLayout {
  // ELS-SIDE-WORKER-GROUPS (대표 12-03): worker-registry rows whose parent is not a pane here are not tabs — they leave the
  // spaces and their counts and are drawn folded per parent in their own section after every tab (sideWorkerItems below).
  rows = rows.filter(row => !isUpdateHelperPane(row.remoteSpace ?? row.workspace, row.title));
  const livePanes = new Set(rows.filter((row) => row.liveParentProcess).map((row) => row.pane));
  const ghosts = new Map(subagentUx?.elsGhosts?.(livePanes));
  const capsuleIds = new Set<string>();
  for (const row of rows) {
    if (!row.capsuleWorkerId) continue;
    capsuleIds.add(row.capsuleWorkerId);
    if (row.stale || row.capsuleGhost === null) ghosts.delete(row.capsuleWorkerId);
    else if (row.capsuleGhost) ghosts.set(row.capsuleWorkerId, row.capsuleGhost);
  }
  const hiddenCount = [...ghosts.values()].filter((ghost) => ghost === 'hidden').length;
  rows = rows.flatMap((row) => {
    if (row.stale && row.capsuleGhost) return [{ ...row, capsuleGhost: null }];
    const ghost = row.capsuleWorkerId ? ghosts.get(row.capsuleWorkerId) : undefined;
    if (ghost === 'hidden') return [];
    if (ghost === 'stalled') return [{ ...row, state: 'stalled', seatState: undefined, capsuleGhost: ghost }];
    return [row];
  });
  const sidebarGroup = (pane: string): ParentSubagentGroup | undefined => {
    const group = subagentUx?.parentGroup(pane);
    if (!group) return undefined;
    const stalled = group.children.filter((child) => child.state === 'working' && ghosts.has(child.workerId)).length;
    return stalled ? { ...group, runningCount: group.runningCount - stalled, wipCount: group.wipCount - stalled } : group;
  };
  const workerRows = rows.filter(isSideWorkerRow);
  if (workerRows.length > 0) rows = rows.filter((row) => !isSideWorkerRow(row));
  // ELS-SIDEBAR-OWNER-GROUP (Terra must 1) — declared before the owned-worker pass reads them (activeOnly used to hit the TDZ).
  const rowHasSubagentWip = (row: SpaceTabRow): boolean => (row.subagentWip ?? sidebarGroup(row.pane)?.wipCount ?? 0) > 0;
  const isRowActive = (row: SpaceTabRow): boolean => isActiveSeat(row) || rowHasSubagentWip(row);
  const owners = new Map<string, SpaceTabRow | undefined>();
  const panesById = new Map(rows.map(row => [row.pane, row]));
  for (const row of rows) {
    const owner = (row.seat ?? isLoopTabTitle(row.title))?.toUpperCase();
    if (!owner || row.exit || row.state === 'exited' || isBareShell(row)) continue;
    owners.set(owner, owners.has(owner) ? undefined : row);
  }
  const ownedWorkers = new Map<string, SpaceTabRow[]>();
  const background = workerRows.flatMap(worker => {
    const direct = worker.parentPane ? panesById.get(worker.parentPane) : undefined;
    const named = [worker.capsuleGroup, ...(worker.capsuleGroupCandidates ?? [])]
      .map(group => (group ? owners.get(group.toUpperCase()) : undefined))
      .find((row): row is SpaceTabRow => row !== undefined);
    const owner = named ?? (direct && !direct.exit && direct.state !== 'exited' && !isBareShell(direct) ? direct : undefined);
    if (!owner) return [worker.capsuleGroupLabel === 'Background' ? { ...worker, capsuleGroup: '' } : worker];
    if (!activeOnly || isRowActive(worker) || worker.pane === selectedPane) {
      const members = ownedWorkers.get(owner.pane) ?? [];
      members.push({ ...worker, wsId: owner.wsId });
      ownedWorkers.set(owner.pane, members);
    }
    return [];
  });
  const listed = rows;
  rows = logicalSpaceRows(rows);
  const chosen = selectedEmpty ?? selectedSpace(rows, selectedPane);
  type Item = { readonly text: string; readonly ws?: string; readonly pane?: string; readonly mode?: 'focus' | 'dim'; readonly color?: SubagentStatusColor; readonly bold?: boolean; readonly coordinator?: boolean; readonly dimTail?: string; readonly group?: { readonly ws: string; readonly folded: boolean }; readonly band?: { readonly name: string; readonly right: string }; readonly painted?: string };
  // 출처: OP #134199/#134203 — 스페이스 줄에는 동작 상태를 표시하지 않는다(조율자 ⭐ 표식과 원격 사망 ✕만).
  const isActing = (row: SpaceTabRow): boolean => !!actingSeat && !row.remote && row.seat === actingSeat;
  const nameOf = (space: Space): string => `${nameHead(space)}${personCount(space.panes)}`;
  // ELS-SCROLL-MOUSE: the agent-count badge («✋n») stays when a long name is cut — the name gives way, never the badge.
  const nameHead = (space: Space): string => `${space.panes.some(isActing) ? '[OP 대행] ' : ''}${space.panes.some((row) => row.stale) ? `${UNREACHABLE_MARK} ` : ''}${space.panes.some((row) => row.role === 'coordinator') ? '⭐ ' : ''}${space.name.toLocaleUpperCase()}${actingSeat && space.panes.some(row => !row.remote && isOpFaceSeat(row.seat)) ? ` → ${actingSeat} acting` : ''}`;
  const badgedLine = (head: string, badge: string, cells: number): string => badge && Bun.stringWidth(head + badge) > cells ? headCells(head, Math.max(1, cells - Bun.stringWidth(badge))) + badge : headCells(head + badge, cells);
  const items: Item[] = [];
  let agentsFrom = -1;   // ELS-SIDE-SPLIT-SCROLL: index of the «─» rule — spaces above it, the pinned agents head and the agents below
  let activeAgentsHead = -1, activeWordCells = 0;
  const pendingEmpty = emptyCoordinators.filter((space) => !listed.some((row) => row.wsId === space.wsId) && !rows.some((row) => row.wsId === space.wsId));
  const addEmpty = (space: typeof pendingEmpty[number]): void => {
    const baton = actingSeat && !space.remote && space.name.toLocaleUpperCase() === 'OP' ? ` → ${actingSeat} acting` : '';
    items.push({ text: headCells(` ${space.stale ? `${UNREACHABLE_MARK} ` : ''}⭐ ${space.name.toLocaleUpperCase()}${baton}`, width), ws: space.wsId, ...(chosen === space.wsId ? { mode: 'focus' as const } : {}) });
  };
  for (const space of pendingEmpty.filter((space) => !space.remote)) addEmpty(space);
  const spaceLine = (space: Space, indent: string): void => {
    const selected = space.wsId === chosen;
    const spaceMain = space.panes.find((p) => !p.capsuleHeadless) ?? space.panes[0]!;
    items.push({ text: badgedLine(` ${indent}${nameHead(space)}`, personCount(space.panes), width - 1), ws: space.wsId, pane: spaceMain.pane, ...(selected ? { mode: 'focus' as const } : {}) });
    // 출처: OP #134227 — 포커스된 스페이스만 2줄(부제 «N agents · 가지»), 그 어떤 스페이스도 2줄을 넘지 않는다.
    const cwd = spaceMain.cwd;
    const branch = cwd ? (baseName(cwd) || cwd) : space.name;
    // HND-ONE-SPACE: a space whose panes run on several hosts says how many — the hosts are badges on its rows, not spaces.
    const hosts = spaceHosts(space.panes);
    const where = hosts.length > 1 ? `${hosts.length} hosts` : branch;
    if (selected) items.push({ text: `   ${indent}${tailCells(`${space.panes.length} agent${space.panes.length === 1 ? '' : 's'} · ${where}`, Math.max(1, width - 3 - indent.length))}`, mode: 'dim' });
  };
  // ELS-FIRST-RUN-FU3 ③: herdr's seat panes are one bundle under a «herdr» head, folded unless one of its spaces is selected.
  const all = spacesOf(rows);
  // A HERDR coordinator must remain visible and ahead of ordinary spaces even
  // when the HERDR bundle is folded. Do not render it again in the bundle.
  const pinned = all.filter((space) => space.wsId.startsWith(HERDR_WS_PREFIX) && space.panes.some((row) => row.role === 'coordinator'));
  const visible = all.filter((space) => !space.wsId.startsWith(HERDR_WS_PREFIX) || pinned.includes(space));
  const herdr = all.filter((space) => space.wsId.startsWith(HERDR_WS_PREFIX) && !pinned.includes(space));
  const herdrOpen = herdr.some((space) => space.wsId === chosen);
  const shownEmptyHosts = new Set<string>();
  const addHostEmpty = (host: string | undefined): void => {
    if (!host || shownEmptyHosts.has(host)) return;
    shownEmptyHosts.add(host);
    for (const space of pendingEmpty.filter((entry) => entry.remote === host)) addEmpty(space);
  };
  for (const space of visible) { addHostEmpty(space.panes[0]?.remote); spaceLine(space, ''); }
  addHostEmpty(herdr[0]?.panes[0]?.remote);
  if (herdr.length > 0) {
    items.push({ text: `${herdrOpen ? ' ▾' : ' ▸'} HERDR · ${herdr.length}` });
    if (herdrOpen) for (const space of herdr) spaceLine(space, '  ');
  }
  for (const space of pendingEmpty) addHostEmpty(space.remote);
  // SIDETAB-STABLE-ORDER: status is a mark only. Pane rows already arrive in journal order; keep that order within each
  // space so working↔idle changes repaint a glyph, never move a row (stale rows also keep their place — ELS-REMOTE-LS-TOLERANCE).
  // «status» remains a legacy mode label only.
  const agentSpaces = [...visible, ...(herdrOpen ? herdr : [])];
  const twoLine = width >= 20;
  if (agentSpaces.length > 0) {
    agentsFrom = items.length;
    items.push({ text: '─'.repeat(width) });
    // ELS-AGENTS-GROUPED-TOGGLE-FU (OP #134722 ②): the head word is the mode — «grouped» keeps herdr's
    // 스페이스별 묶음, «status» flattens every space's panes into one rank order(같은 계수 — OP #134223).
    const orderWord = agentsOrder === 'status' ? 'status' : 'grouped';
    const allCount = agentSpaces.reduce((sum, space) => sum + space.panes.filter((row) => !isBareShell(row)).length, 0);
    const activeCount = agentSpaces.reduce((sum, space) => sum + space.panes.filter((row) => isRowActive(row) || recentlyIdle.has(spaceTabKey(row))).length, 0);
    const filterWord = activeOnly ? `◉ Active · ${activeCount}` : `○ All · ${allCount}`;
    activeAgentsHead = items.length;
    activeWordCells = Bun.stringWidth(filterWord);
    items.push({ text: ` ${filterWord}${' '.repeat(Math.max(1, width - 1 - activeWordCells - orderWord.length))}${orderWord}` });
    const keep = (row: SpaceTabRow): boolean => ownedWorkers.has(row.pane) || !activeOnly || isRowActive(row) || recentlyIdle.has(spaceTabKey(row)) || row.pane === selectedPane;
    // `agentSpaces` and each `panes` array follow journal order. Do not sort by activity or state.
    const rankedAll: readonly { readonly space: Space; readonly row: SpaceTabRow }[] = agentSpaces.flatMap((space) => fixedSeatPriority(coordinatorFirst(space.panes.map((row) => ({ space, row })), space.name)));
    // SIDETAB-LOOP-AGENTS-UNDER-SPACE: a loop-agent tab («↻ <id>») is drawn as a heartbeat row under its space, not as a seat row.
    const isLoop = (row: SpaceTabRow): boolean => isLoopTabTitle(row.title) !== undefined;
    const ranked = rankedAll.filter((entry) => keep(entry.row) && !isLoop(entry.row));
    const loopsWithWorkers = rankedAll.filter(entry => isLoop(entry.row) && ownedWorkers.has(entry.row.pane));
    // ELS-PANE-LABEL-MODEL-FIRST: an entry reads «<mark> <SEAT> <model>» and, dim under it, «cell · @lent space · runtime (not
    // eln) · ⇄host · age» (agent-entry.ts). «grouped» draws a «⊟ SPACE · n» head per space; when the entries would not fit, every
    // group but the selected pane's folds to its head («⊞») — a click on a head selects its first pane and so opens it.
    const now = Date.now();
    const workerItemsFor = (row: SpaceTabRow): Item[] => (ownedWorkers.get(row.pane) ?? []).map(worker => {
      const tier = worker.capsuleTier ? `[${worker.capsuleTier}]` : undefined;
      const badge = [tier, worker.capsuleElapsed].filter(Boolean).join(' ');
      const tail = [worker.state === 'stalled' ? 'Stalled' : undefined, badge].filter(Boolean).map(value => ` · ${value}`).join('');
      return {
        text: fitKeepingTail(`  ↳ ${leadMark(worker)} ${worker.title}`, tail, width),
        pane: worker.pane,
        ws: worker.wsId,
        ...(worker.pane === selectedPane ? { mode: 'focus' as const } : {}),
      };
    });
    const entryItems = (list: readonly { readonly space: Space; readonly row: SpaceTabRow }[]): Item[] & { shown?: number } => {
      const out: Item[] & { shown?: number } = [];
      out.shown = 0;
      const ordered = nestWorkerChildren(list);
      // ELS-SIDE-REMOTE-GROUP (대표 11-25 21:5x): an exited pane (dead shell twin or a pane whose program ended) sits in a dim
      // «exited» tail of its group — never with a success glyph — and a seat that is live anywhere shows no exited twin.
      const liveSeat = new Set(rows.filter((one) => one.seat && !isBareShell(one) && one.state !== 'exited' && !one.exit).map((one) => one.seat!));
      const placed = agentPanelRows(ordered, rows).map((one) => ({ ...one, exited: one.exited || one.entry.row.state === 'exited' || !!one.entry.row.exit }))
;
      const tail = placed.filter((one) => one.exited).filter((one, at, all) => !one.entry.row.seat || !liveSeat.has(one.entry.row.seat) && all.findIndex((x) => x.entry.row.seat === one.entry.row.seat) === at);
      for (const { entry: { space, row }, exited } of [...placed.filter((one) => !one.exited), ...tail]) {
        out.shown!++;
        if (exited) {
          out.push({ text: headCells(` ${EXITED_MARK} ${row.seat ?? tabName(row.title)}${row.remote ? `@${row.remote.toLowerCase()}` : ''} exited${row.exit ? ` · ${row.exit.reason}` : ''}`, width), pane: row.pane, ws: space.wsId, ...(row.pane === selectedPane ? { mode: 'focus' as const } : { mode: 'dim' as const }) });
          // DEMO-PANE-EXIT-VISIBLE: the exited pane's last screen line, dim under it.
          if (twoLine && row.exit?.last) out.push({ text: headCells(`       ${row.exit.last}`, width), mode: 'dim' });
          continue;
        }
        const subGroup = sidebarGroup(row.pane);
        const mark = row.stale ? UNREACHABLE_MARK : leadMark(row, subGroup);
        const coordinator = isSpaceCoordinatorRow(row, space.name);
        // DEMO-FANOUT-LIVE-OP-SEAT: a worker child sits indented under its parent («↳») with ✓ once its task turn finished;
        // the parent carries «done/total» of its children.
        const child = !!row.parentPane && ordered.some((entry) => entry.row.pane === row.parentPane);
        const progress = workerProgress(row.pane, rows);
        const indent = child ? '  ↳ ' : '';
        const entry = agentEntry({ name: `${row.seat ?? (row.agent && labelName(row) === row.agent ? space.name.toLocaleUpperCase() : labelName(row))}${row.remote ? `@${row.remote.toLowerCase()}` : ''}`, title: tabName(row.title), ...(row.agent ? { agent: row.agent } : {}), ...(row.model ? { model: row.model } : {}), ...(row.command ? { command: row.command } : {}), groupSpace: space.name, ...(row.remote ? { remote: row.remote } : {}), ...(row.lastEventAtMs ? { lastEventAtMs: row.lastEventAtMs } : {}), ...(row.display ? { display: row.display } : {}) }, now);
        const capsuleBadge = row.capsuleWorkerId ? [row.capsuleTier ? `[${row.capsuleTier}]` : undefined, row.capsuleElapsed].filter(Boolean).join(' ') : '';
        const capsuleSuffix = row.capsuleGhost ? ` · ${PARENT_GONE}` : capsuleBadge ? ` ${capsuleBadge}` : '';
        const detail = row.capsuleWorkerId
          ? [row.capsuleKind, row.capsuleTier, row.capsuleElapsed, entry.detail].filter(Boolean).join(' · ')
          : entry.detail;
        out.push({ text: badgedLine(` ${indent}${mark} ${isActing(row) ? '[OP 대행] ' : ''}${entry.head}`, `${row.ceoBadge ? ` ${CEO_CROWN_BADGE}` : ''}${row.master ? ` ${masterBadge(row)}` : ''}${row.stale ? '' : unreadBadge(row)}${child && workerDone(row) ? ' ✓' : ''}${progress ? ` ${progress.done}/${progress.total}` : ''}${capsuleSuffix}`, width - 1), pane: row.pane, ws: space.wsId, ...(row.capsuleGhost ? { color: 'yellow' as const } : {}), ...(row.spaceCoordinator || coordinator ? { bold: true } : {}), ...(coordinator ? { coordinator: true } : {}), ...(entry.model ? { dimTail: entry.model } : {}), ...(row.pane === selectedPane ? { mode: 'focus' as const } : {}) });
        if (twoLine && detail) out.push({ text: headCells(`    ${child ? '    ' : ''}${detail}`, width), mode: 'dim' });
        out.push(...workerItemsFor(row));
        for (const sub of subagentUx?.elsLeftRows(row.pane) ?? []) {
          if (ghosts.has(sub.workerId) || capsuleIds.has(sub.workerId)) continue;
          out.push({
            text: headCells(sub.text, width),
            pane: sub.spectatorPaneId,
            ws: space.wsId,
            color: sub.color,
            ...(sub.spectatorPaneId === selectedPane ? { mode: 'focus' as const } : sub.collapsed ? { mode: 'dim' as const } : {}),
          });
        }
      }
      return out;
    };
    if (agentsOrder === 'status') items.push(...entryItems([...ranked, ...loopsWithWorkers]));
    else {
      // ELS-SIDE-REMOTE-GROUP: a remote seat joins its SPACE's group (TC-H-REMOTE-1 → TC, by the seat's first word); with no
      // such local space it gets a group named after that word (or its host) — a raw remote workspace id is never a heading.
      const localByName = new Map(agentSpaces.filter((space) => !space.panes[0]?.remote || space.wsId.startsWith(LOGICAL_WS_PREFIX)).map((space) => [space.name.toLocaleUpperCase(), space]));
      const made = new Map<string, Space>();
      const homeOf = (entry: { readonly space: Space; readonly row: SpaceTabRow }): Space => {
        if (!entry.row.remote) return entry.space;
        // REMOTE-HAND-HND-POOL (대표 11-30 09:4x): a remote row whose own space has a local namesake (minim5's HND → HQ's HND) is
        // drawn there — the remote hands sit in the one hand pool's group; the seat's first word is the fallback.
        const named = entry.row.remoteSpace ? localByName.get(entry.row.remoteSpace.toLocaleUpperCase()) : undefined;
        if (named) return named;
        const word = (entry.row.seat ?? '').split('-')[0]!.toLocaleUpperCase();
        const local = word ? localByName.get(word) : undefined;
        if (local) return local;
        const name = word || entry.row.remote.toLocaleUpperCase();
        const key = `remote-group:${name}`;
        if (!made.has(key)) made.set(key, { wsId: key, name, panes: [] });
        return made.get(key)!;
      };
      const homed = ranked.map((entry) => ({ ...entry, home: homeOf(entry) }));
      // ELS-SIDEBAR-OWNER-GROUP (Terra must 3) — a loop-only space keeps its group with or without owned workers.
      const loopHomes = new Set(rankedAll.filter(entry => isLoop(entry.row)).map(homeOf));
      const homes = [...agentSpaces.filter(space => loopHomes.has(space) || homed.some(entry => entry.home === space)), ...made.values()];
      const groups = homes.map((space) => ({ space, list: fixedSeatPriority(coordinatorFirst(homed.filter((entry) => entry.home === space), space.name)) }))
        .map((group) => ({ ...group, items: entryItems(group.list) })).filter(group => (group.items.shown ?? 0) > 0 || loopHomes.has(group.space));
      const opened = groups.map((group) => group.items);
      const room = height - (height >= 3 ? 1 : 0) - (height >= 2 ? 1 : 0);
      // ELS-GROUP-FOLD-CONTROL: the person's choice first (folded stays folded, opened is never auto-folded); then fold the
      // biggest UNTOUCHED unselected groups, only as many as it takes to fit. Past that the scrollbar (and the wheel) takes over.
      const folds = new Set<number>(groups.map((group, at) => groupFolds.get(group.space.wsId) === true ? at : -1).filter((at) => at >= 0));
      // ELS-SIDE-SPLIT-SCROLL: in the split list the spaces have their own region — only the agents region's rows count.
      const split = splitRooms(room, agentsFrom);
      let need = (split ? items.length - agentsFrom - PINNED_AGENT_ROWS : items.length) + groups.length + opened.reduce((sum, list, at) => sum + (folds.has(at) ? 0 : list.length), 0) - (split ? split.agents : room);
      for (const at of groups.map((_, at) => at).sort((x, y) => opened[y]!.length - opened[x]!.length)) {
        if (need <= 0 || groups.length < 2) break;
        if (folds.has(at) || groupFolds.has(groups[at]!.space.wsId)) continue;
        if (groups[at]!.list.some((entry) => entry.row.pane === selectedPane)) continue;
        folds.add(at);
        need -= opened[at]!.length;
      }
      groups.forEach((group, at) => {
        const folded = folds.has(at);
        // SIDETAB-SPACE-HEADER-BAND (대표 11-26 07:1x): a full-width band · bold name · count (and ✋) on the right · ⌄/› fold.
        const count = `${activeOnly ? `${group.items.shown}/${rankedAll.filter((entry) => !isBareShell(entry.row) && homeOf(entry) === group.space).length}` : group.items.shown}${personCount(group.list.map((entry) => entry.row))}`;
        const loops = rankedAll.filter((entry) => isLoop(entry.row) && homeOf(entry) === group.space).map((entry) => entry.row).sort((a, b) => a.title.localeCompare(b.title));
        const loopErrors = loops.filter((row) => loopFacts.get(isLoopTabTitle(row.title)!)?.tone === 'error').length;
        const loopCount = loops.length ? ` ↻${loops.length}${loopErrors ? ` ✖${loopErrors}` : ''}` : '';
        items.push({ text: ` ${folded ? GROUP_FOLDED : GROUP_OPEN} ${group.space.name.toLocaleUpperCase()} ${count}${loopCount}`, band: { name: group.space.name.toLocaleUpperCase(), right: `${count}${loopCount}` }, ws: group.space.wsId, pane: (group.list[0]?.row ?? loops[0])?.pane, group: { ws: group.space.wsId, folded } });
        if (!folded) items.push(...opened[at]!);
        if (!folded && loops.length) {
          // «↻ loops n» sub-header (its own fold, open by default) and one heartbeat row per loop tab — a click selects that tab.
          const key = loopFoldKey(group.space.wsId);
          const loopsFolded = groupFolds.get(key) ?? loopsFoldedByDefault(loops.length);
          items.push({ text: loopsSubHead(loops.length, loopsFolded, loopErrors), mode: 'dim', ws: group.space.wsId, pane: loops[0]!.pane, group: { ws: key, folded: loopsFolded } });
          if (!loopsFolded) for (const row of loops) {
            const id = isLoopTabTitle(row.title)!;
            items.push({ text: heartbeatRow(id, loopFacts.get(id), now, width, false), painted: heartbeatRow(id, loopFacts.get(id), now, width, true), pane: row.pane, ws: group.space.wsId, ...(row.pane === selectedPane ? { mode: 'focus' as const } : {}) });
            items.push(...workerItemsFor(row));
          }
        }
      });
    }
  }
  const workerItems = sideWorkerItems(background, selectedPane, width, groupFolds, activeOnly);
  if (workerItems.length > 0) {
    if (agentsFrom < 0) {
      agentsFrom = items.length;
      items.push({ text: '─'.repeat(width) });
      // ELS-SIDEBAR-HUMAN-FIRST: the section's own folded line IS the header (one line); the dim «Workers · n» head only when it is open.
      const sectionFolded = workerItems[0]?.group?.ws === WORKER_SECTION_KEY;
      if (!sectionFolded) items.push({ text: ` Workers · ${background.length}`, mode: 'dim' });
    }
    items.push(...workerItems);
  }
  for (const group of subagentUx?.allGroups ?? []) {
    for (const child of group.children) {
      if (ghosts.get(child.workerId) !== 'stalled' || capsuleIds.has(child.workerId)) continue;
      items.push({ text: headCells(`  ↳ ⏸ ${PARENT_GONE} · ${child.goal}`, width), color: 'yellow', pane: child.spectatorPaneId, ws: listed.find((row) => row.pane === selectedPane)?.wsId ?? listed[0]?.wsId ?? 'CAPSULES', ...(child.spectatorPaneId === selectedPane ? { mode: 'focus' as const } : {}) });
    }
  }
  if (hiddenCount > 0) items.splice(agentsFrom < 0 ? 0 : agentsFrom + PINNED_AGENT_ROWS, 0, { text: headCells(` ${hiddenCount} stalled hidden`, width), mode: 'dim' });
  const head = height >= 3;
  const foot = height >= 2;
  const room = height - (head ? 1 : 0) - (foot ? 1 : 0);
  const lines: string[] = [];
  const spaces: { y: number; ws: string; pane: string }[] = [];
  const emptySpaces: { y: number; ws: string }[] = [];
  const groupHeads: { y: number; ws: string; folded: boolean }[] = [];
  const hasGroups = items.some((item) => item.group);
  const foldAt = width - FOLD_ALL_WORDS.length - 1;
  const foldAll = head && hasGroups && foldAt >= SPACE_LIST_HEAD.length + 1
    ? { y: 1, expand: { y: 1, from: foldAt, to: foldAt + 5 }, collapse: { y: 1, from: foldAt + 6, to: foldAt + 11 } } : undefined;
  // DEMO-ONBOARD-EN-COPY & ELS-CEO-BADGE-FAILOVER: red whenever waiting CEO count > 0 (with oldest age when supplied); unreadable = dim note.
  const ceoWaitingLine = ceoOldestAgeMs !== undefined
    ? ` 🔴 CEO waiting: ${ceoPendingRed} · ${formatCeoWaitingAge(ceoOldestAgeMs)}`
    : ` 🔴 CEO waiting: ${ceoPendingRed}`;
  if (head) lines.push(ceoPendingRed > 0
    ? `\u001b[31m${fitCells(ceoWaitingLine, width)}\u001b[39m`
    : ceoPendingRed < 0
      ? `\u001b[2m${fitCells(' CEO inbox unavailable', width)}\u001b[22m`
      : `\u001b[2m${fitCells(foldAll ? `${SPACE_LIST_HEAD}${' '.repeat(foldAt - SPACE_LIST_HEAD.length)}${FOLD_ALL_WORDS}` : SPACE_LIST_HEAD, width)}\u001b[22m`);
  let activeBox: SidebarBox | undefined;
  // Paint items[from, from+count) at the next lines, `start` = the region's first shown item; a bar when it overflows.
  const paint = (region: readonly Item[], offset: number, start: number, count: number, overflow: boolean): void => {
    const bar = overflow ? scrollbarCells(start, region.length, count) : [];
    const textWidth = overflow ? width - 1 : width;
    for (let row = 0; row < count; row++) {
      const item = region[start + row];
      const glyph = overflow ? `\u001b[2m${bar[row] ?? ' '}\u001b[22m` : '';
      if (!item) { lines.push(`${' '.repeat(textWidth)}${glyph}`); continue; }
      if (offset + start + row === activeAgentsHead) activeBox = { y: lines.length + 1, from: 1, to: 1 + activeWordCells };
      if (item.group) groupHeads.push({ y: lines.length + 1, ws: item.group.ws, folded: item.group.folded });
      if (item.ws !== undefined) {
        if (item.pane !== undefined) spaces.push({ y: lines.length + 1, ws: item.ws, pane: item.pane });
        else emptySpaces.push({ y: lines.length + 1, ws: item.ws });
      }
      if (item.band && item.group) { lines.push(spaceHeadBand(item.group.folded, item.band.name, item.band.right, textWidth) + glyph); continue; }
      if (item.painted !== undefined && item.mode !== 'focus' && Bun.stringWidth(item.text) === textWidth) { lines.push(item.painted + glyph); continue; }
      const fitted = dimModelTail(fitCells(item.text, textWidth), item.dimTail, !!item.bold);
      const bolded = item.bold ? `\u001b[1m${fitted}\u001b[22m` : fitted;
      const colored = item.color === 'red' ? `\u001b[31m${bolded}\u001b[39m`
        : item.color === 'green' ? `\u001b[32m${bolded}\u001b[39m`
        : item.color === 'yellow' ? `\u001b[33m${bolded}\u001b[39m`
        : bolded;
      const text = item.coordinator ? `${COORDINATOR_ON}${colored}${COORDINATOR_OFF}` : colored;
      lines.push((item.mode === 'focus' ? `${FOCUS_ON}${text}${FOCUS_OFF}` : (item.mode === 'dim' || item.color === 'dim') ? `\u001b[2m${text}\u001b[22m` : text) + glyph);
    }
  };
  // ELS-SIDE-SPLIT-SCROLL (대표 11-25 22:3x «스페이스 영역은 고정 · 에이전트 영역만 스크롤»): from a real side list the spaces
  // are a fixed region (all of them up to 40% of the rows — past that, their own small scroll), the «─» rule and the agents
  // head are pinned under it, and the agents are the only region the wheel, the scrollbar and ctrl+b PgUp/PgDn/Home/End move.
  const split = splitRooms(room, agentsFrom);
  let listScroll: ListScroll | undefined;
  let spacesScroll: ListScroll | undefined;
  let agentsTop: number | undefined;
  if (split) {
    const spaceItems = items.slice(0, agentsFrom);
    const agentOffset = agentsFrom + PINNED_AGENT_ROWS;
    const agentItems = items.slice(agentOffset);
    const spaceOver = spaceItems.length > split.spaces;
    const focusSpace = Math.max(0, spaceItems.findIndex((item) => item.mode === 'focus'));
    const spaceTail = spaceItems[focusSpace + 1]?.mode === 'dim' ? 1 : 0;
    const spaceStart = !spaceOver ? 0 : spacesTop !== undefined ? Math.max(0, Math.min(spaceItems.length - split.spaces, Math.floor(spacesTop)))
      : Math.max(0, Math.min(spaceItems.length - split.spaces, focusSpace + spaceTail + 1 - split.spaces, focusSpace));
    const spaceTop = lines.length + 1;
    paint(spaceItems, 0, spaceStart, split.spaces, spaceOver && split.spaces >= 3);
    if (spaceOver) spacesScroll = { start: spaceStart, total: spaceItems.length, room: split.spaces, x: width, y: spaceTop };
    paint(items.slice(agentsFrom, agentOffset), agentsFrom, 0, PINNED_AGENT_ROWS, false);
    const agentOver = agentItems.length > split.agents;
    const agentFocus = agentItems.map((item) => item.mode).lastIndexOf('focus');
    // Follow the selection with its group head in view when both fit (the head says whose agent it is).
    const groupAt = agentFocus < 0 ? -1 : agentItems.slice(0, agentFocus + 1).map((item) => !!item.group).lastIndexOf(true);
    const lowest = agentFocus + (agentItems[agentFocus + 1]?.mode === 'dim' ? 2 : 1) - split.agents;
    const follow = agentFocus < 0 ? 0 : Math.max(0, Math.min(agentItems.length - split.agents, Math.max(lowest, Math.min(agentFocus - Math.floor(split.agents / 2), groupAt < 0 ? agentFocus : groupAt))));
    const agentStart = !agentOver ? 0 : listTop !== undefined ? Math.max(0, Math.min(agentItems.length - split.agents, Math.floor(listTop))) : follow;
    const agentTop = lines.length + 1;
    agentsTop = agentTop;
    paint(agentItems, agentOffset, agentStart, split.agents, agentOver);
    if (agentOver) listScroll = { start: agentStart, total: agentItems.length, room: split.agents, x: width, y: agentTop };
  } else {
    const at = Math.max(0, items.findIndex((item) => item.mode === 'focus'));
    // ELS-SCROLL-MOUSE: the selected AGENT row (below its space line) must be in view too — with 40+ agents it is far below.
    const agentAt = items.map((item) => item.mode).lastIndexOf('focus');
    const tail = items[at + 1]?.mode === 'dim' ? 1 : 0;      // the selected name and its path line show together
    const scrolls = items.length > room && room > 0;
    // (from 10 rows — a real side list; a few-row strip keeps the selected space line first, as before)
    const keepInView = (first: number): number => room >= 10 && (agentAt < first || agentAt >= first + room) ? Math.max(0, Math.min(items.length - room, agentAt - Math.floor(room / 2))) : first;
    const overflow = scrolls && room >= 3;   // the bar (and the person's own offset) from three rows: a bar in one or two rows is noise
    // ELS-SCROLL-MOUSE: a scrolled list (wheel · scrollbar · ctrl+b PgUp/PgDn/Home/End) keeps its offset; otherwise the selection stays in view.
    const start = !scrolls ? 0 : overflow && listTop !== undefined ? Math.max(0, Math.min(items.length - room, Math.floor(listTop)))
      : keepInView(Math.min(at, Math.max(Math.min(Math.max(0, at - Math.floor(room / 2)), items.length - room), at + tail + 1 - room)));
    paint(items, 0, start, Math.max(0, Math.min(room, items.length - start)), overflow);
    if (overflow) listScroll = { start, total: items.length, room, x: width, y: head ? 2 : 1 };
    while (lines.length < height - (foot ? 1 : 0)) lines.push(overflow ? `${' '.repeat(width - 1)}\u001b[2m${scrollbarCells(start, items.length, room)[lines.length - (head ? 1 : 0)] ?? ' '}\u001b[22m` : ' '.repeat(width));
  }
  while (lines.length < height - (foot ? 1 : 0)) lines.push(' '.repeat(width));
  let newBox: SidebarBox | undefined;
  let menuBox: SidebarBox | undefined;
  if (foot) {
    const gap = SPACE_LIST_END.indexOf('new');
    newBox = { y: lines.length + 1, from: gap, to: gap + 3 };
    menuBox = { y: lines.length + 1, from: SPACE_LIST_END.indexOf('menu'), to: SPACE_LIST_END.indexOf('menu') + 4 };
    lines.push(fitCells(SPACE_LIST_END, width));
  }
  return { lines, spaces, emptySpaces, ...(newBox ? { newBox, menuBox: menuBox! } : {}), ...(listScroll ? { scroll: listScroll } : {}), ...(spacesScroll ? { spacesScroll } : {}), ...(agentsTop !== undefined ? { agentsTop } : {}),
    ...(hasGroups ? { groupHeads } : {}), ...(activeBox ? { activeBox } : {}), ...(foldAll && ceoPendingRed === 0 ? { foldAll } : {}) };
}

/** `head` cut by cells so `tail` always shows whole after it. */
const fitKeepingTail = (head: string, tail: string, width: number): string =>
  tail && Bun.stringWidth(head + tail) > width ? headCells(head, Math.max(1, width - Bun.stringWidth(tail))) + tail : headCells(head + tail, width);

/** ELS-SIDE-WORKER-GROUPS: a headless worker row the server put in a parent group (its parent is not a pane of this server). */
export const isSideWorkerRow = (row: Pick<SpaceTabRow, 'capsuleHeadless' | 'capsuleGroup'>): boolean => row.capsuleHeadless === true && row.capsuleGroup !== undefined;

/** ELS-SIDEBAR-HUMAN-FIRST: the group's display label from the server — any member carries it (the parent's goal · «OP 서브에이전트» · a short id). */
const workerGroupLabelOf = (members: readonly SpaceTabRow[]): string | undefined =>
  members.find((row) => (row.capsuleGroupLabel ?? '').trim())?.capsuleGroupLabel;

/**
 * ELS-SIDE-WORKER-GROUPS: one line per parent — «› JUDGE-BUTLER ▸ 8 e4-run capsules (2 running)» — folded by default (a click on
 * the line or ctrl+b on a member toggles it, the same group fold as a space); opened, each member under it with its real body
 * word. Groups keep first-seen order (a state change repaints, never moves a line). «Active» keeps only groups with a running member.
 */
export function sideWorkerItems(workers: readonly SpaceTabRow[], selectedPane: string | undefined, width: number, groupFolds: GroupFolds = new Map(), activeOnly = false, workersCollapsedByDefault = true): { readonly text: string; readonly ws?: string; readonly pane?: string; readonly mode?: 'focus' | 'dim'; readonly color?: SubagentStatusColor; readonly group?: { readonly ws: string; readonly folded: boolean } }[] {
  const groups = new Map<string, SpaceTabRow[]>();
  for (const row of workers) {
    const key = row.capsuleGroup ?? '';
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  const membersAll = [...workers];
  const out: { text: string; ws?: string; pane?: string; mode?: 'focus' | 'dim'; color?: SubagentStatusColor; group?: { ws: string; folded: boolean } }[] = [];
  // ELS-SIDEBAR-HUMAN-FIRST: the whole section folds to ONE line («40 tasks · 1 running») until the person opens it — the
  // person's choice (groupFolds[WORKER_SECTION_KEY]) first, then the policy default (workers_collapsed_by_default).
  const sectionFolded = groupFolds.get(WORKER_SECTION_KEY) ?? workersCollapsedByDefault;
  if (workers.length > 0 && sectionFolded) {
    const summary = workerSectionSummary(membersAll.map((row) => ({ state: wordOfState(row.state) })));
    out.push({ text: fitKeepingTail(` ${GROUP_FOLDED} Workers ▸ ${summary}`, '', width), group: { ws: WORKER_SECTION_KEY, folded: true } });
    return out;
  }
  for (const [group, members] of groups) {
    const running = members.some((row) => wordOfState(row.state) === 'working');
    const holdsSelection = members.some((row) => row.pane === selectedPane);
    if (activeOnly && !running && !holdsSelection) continue;
    const key = workerGroupKey(group);
    const folded = groupFolds.get(key) ?? (holdsSelection ? false : WORKER_GROUP_FOLDED_BY_DEFAULT);
    const summary = workerGroupSummaryParts(members.map((row) => ({ state: wordOfState(row.state), ...(row.capsuleKind ? { kindLabel: row.capsuleKind } : {}), ...(row.capsuleFanout ? { fanout: row.capsuleFanout } : {}) })));
    const stalled = members.filter((row) => row.capsuleGhost === 'stalled').length;
    const stallTail = stalled ? ` · ${stalled} ${running ? 'stalled' : PARENT_GONE}` : '';
    const headText = ` ${folded ? GROUP_FOLDED : GROUP_OPEN} ${workerGroupName(group, workerGroupLabelOf(members))} ▸ ${summary.main}`;
    out.push({ text: fitKeepingTail(headText, summary.running + stallTail, width), group: { ws: key, folded }, ...(running ? {} : { mode: 'dim' as const }) });
    if (folded) continue;
    for (const row of members) {
      const title = row.capsuleFanout && row.title.startsWith(`${row.capsuleFanout}:`) ? row.title.slice(row.capsuleFanout.length + 1) : row.title;
      const badge = row.capsuleGhost ? ` · ${PARENT_GONE}` : `${row.state === 'stalled' ? ' · Stalled' : ''}${row.capsuleElapsed ? ` ${row.capsuleElapsed}` : ''}`;
      out.push({ text: fitKeepingTail(`   ${row.capsuleGhost ? STALL_MARK : leadMark(row)} ${title}`, badge, width - 1), pane: row.pane, ws: row.wsId, ...(row.capsuleGhost ? { color: 'yellow' as const } : {}), ...(row.pane === selectedPane ? { mode: 'focus' as const } : {}) });
      // The kind word is on the group line when every member shares it; a member says its own only in a mixed group.
      const detail = [summary.mixed ? row.capsuleKind : undefined, row.capsuleTier].filter(Boolean).join(' · ');
      if (width >= 20 && detail) out.push({ text: headCells(`      ${detail}`, width), mode: 'dim' });
    }
  }
  return out;
}

/** The folded space list: exactly `height` lines of `width` cells (see layoutSpaceList for the hit boxes). */
export const buildSpaceList = (rows: readonly SpaceTabRow[], selectedPane: string | undefined, width: number, height: number, home?: string): string[] =>
  layoutSpaceList(rows, selectedPane, width, height, home).lines;

export interface TabRow {
  /** The row, or none when the selected workspace has no panes. */
  readonly line?: string;
  /** Each tab's columns in the row (zero-based, end exclusive) and its pane — for clicks. */
  readonly tabs: readonly { readonly from: number; readonly to: number; readonly pane: string }[];
  /** ELS-NEW-TAB-NAME-WIDGET: the «+» cell (zero-based, end exclusive) — a click opens the new-tab name prompt. Absent when the row overflows («›» instead). */
  readonly plus?: { readonly from: number; readonly to: number };
  /** ELS-SCROLL-MOUSE: the first shown tab, the tab count, and the «‹ n more» / «n more ›» cells (clicks scroll the row). */
  readonly first?: number;
  readonly count?: number;
  readonly prev?: { readonly from: number; readonly to: number };
  readonly next?: { readonly from: number; readonly to: number };
  /** SUBAGENT-WORKING-UX ①: rendered lines & clickable spectator targets under the parent tab strip. */
  readonly subagentHeaderLines?: readonly string[];
  readonly subagentHeaderHits?: readonly { readonly yOffset: number; readonly pane: string }[];
}

// ELS-FIRST-RUN-FU3 (OP #101592 · #101606): the tab row reads like herdr's — one name per tab, «+» (new tab) last.
// ELS-AGENT-STATUS-UNKNOWN-AND-TAB-BAR (OP 11-23): no runtime emoji on a tab (the agents list shows the runtime); ⭐ marks the
// space's coordinator tab; one status glyph only when the tab is not plainly working or idle; two cells of padding inside
// each tab and two between tabs. A narrow row cuts the name, never the glyphs. No command path (a path keeps its last name), no build badge, no status dot, no ▸.
// ELS-TAB-STYLE-HERDR (decision 11-21): herdr's look — names UPPERCASE (display only; the stored title is untouched), each tab a padded
// block: the focused one on a blue background (SGR 44;37), every other one on a gray background (SGR 100;37). Basic 16-colour SGR.
const TAB_SEP = '  ';
const TAB_PAD = '  ';
const NEW_TAB = '+';
export const GROUP_OPEN = '⌄';
export const GROUP_FOLDED = '›';
// Theme token: a mid grey band reads a shade off the panel on both dark and light terminals (bright-black background).
export const SPACE_HEAD_BAND_ON = '\u001b[100m';
export const SPACE_HEAD_BAND_OFF = '\u001b[49m';
/** SIDETAB-SPACE-HEADER-BAND: one group header row, exactly `width` display cells (CJK/emoji-aware) inside the band. */
export function spaceHeadBand(folded: boolean, name: string, right: string, width: number): string {
  if (width <= 0) return '';
  const lead = ` ${folded ? GROUP_FOLDED : GROUP_OPEN} `;
  const tail = right ? `${right} ` : '';
  const nameRoom = Math.max(0, width - Bun.stringWidth(lead) - Bun.stringWidth(tail) - 1);
  if (Bun.stringWidth(lead) + Bun.stringWidth(tail) + 1 > width) return `${SPACE_HEAD_BAND_ON}${fitCells(`${lead}${name}`, width)}${SPACE_HEAD_BAND_OFF}`;
  const shown = Bun.stringWidth(name) <= nameRoom ? name : `${clipCells(name, Math.max(0, nameRoom - 1))}…`;
  const gap = width - Bun.stringWidth(lead) - Bun.stringWidth(shown) - Bun.stringWidth(tail);
  return `${SPACE_HEAD_BAND_ON}${lead}\u001b[1m${shown}\u001b[22m${' '.repeat(gap)}${tail}${SPACE_HEAD_BAND_OFF}`;
}
/** ELS-SIDE-MODEL-DIM (대표 11-26): the model tail of an agent entry («TC terra») is faint (SGR 2); the seat name stays normal.
 *  Only escapes are inserted, so the cell width of the fitted line is unchanged (CJK/emoji safe). A tail cut off by the fit is left alone. */
export function dimModelTail(fitted: string, model: string | undefined, bold = false): string {
  if (!model) return fitted;
  const at = fitted.lastIndexOf(` ${model}`);
  if (at < 0) return fitted;
  const from = at + 1, to = from + model.length;
  return `${fitted.slice(0, from)}${MODEL_DIM_ON}${model}${MODEL_DIM_OFF}${bold ? '\u001b[1m' : ''}${fitted.slice(to)}`;
}
export const MODEL_DIM_ON = '\u001b[2m';
export const MODEL_DIM_OFF = '\u001b[22m';
/** SIDETAB-POLISH-1126: the space coordinator's row — bold in the terminal palette's cyan (SGR 36). A 16-colour palette slot,
 *  so it follows the terminal's own light/dark theme (no fixed RGB); reverse video (the selection) still reads over it. */
export const COORDINATOR_ON = '\u001b[36m';
export const COORDINATOR_OFF = '\u001b[39m';

const FOCUS_ON = '\u001b[7m';
const FOCUS_OFF = '\u001b[27m';
export const TAB_ACTIVE_ON = '\u001b[44;37m';
export const TAB_INACTIVE_ON = '\u001b[100;37m';
export const TAB_OFF = '\u001b[49;39m';
const BADGE = /\s*\[[^\]]*\]\s*$/;

/** A tab's name: the pane title without its build badge(s); a command path keeps only its last name. */
export function tabName(title: string): string {
  let name = title;
  while (BADGE.test(name)) name = name.replace(BADGE, '');
  name = name.trim();
  return name.startsWith('/') ? baseName(name.split(/\s+/)[0]!) : name;
}

/** Insert escape marks into a PLAIN line at cell positions, in one pass (escapes take no width, so click ranges stay). */
export function markCells(line: string, marks: readonly { readonly at: number; readonly text: string }[]): string {
  let out = '';
  let used = 0;
  const at = (cell: number): string => marks.filter((mark) => mark.at === cell).map((mark) => mark.text).join('');
  for (const { segment } of new Intl.Segmenter().segment(line)) {
    out += at(used);
    out += segment;
    used += Bun.stringWidth(segment);
  }
  return out + at(used);
}

/** Wrap cells [from, to) of a plain line in reverse video. */
export function focusCells(line: string, from: number, to: number): string {
  return markCells(line, [{ at: from, text: FOCUS_ON }, { at: to, text: FOCUS_OFF }]);
}

const DIM_ON = '\u001b[2m';
const DIM_OFF = '\u001b[22m';

/**
 * ELS-TAB-NAME-LABEL-FIRST: the tab reads the seat/tab name (its title) first; the agent kind (eln · codex · claude · grok)
 * names it only when the title is empty or just a default command name (a shell, an agent or chat CLI, a runtime wrapper).
 * The kind stays visible in the agents list and the dropdown's emoji. 출처: #39040 put the kind over every title («JUD-B» read «ELN»).
 */
const DEFAULT_COMMAND_NAMES = new Set([...SHELLS, ...AGENTS, ...CHATS, ...WRAPPERS, ...AGENT_KINDS]);
const labelName = (row: SpaceTabRow): string => {
  const name = tabName(row.title);
  if (!row.agent) return name;
  return name === '' || DEFAULT_COMMAND_NAMES.has(name.replace(/^-/, '').toLowerCase()) ? row.agent : name;
};

/** The dropdown list's «emoji [⇄host ]name» line: a pane of another host carries ⇄host (the local host has no mark). */
const remoteLabel = (row: SpaceTabRow): string => {
  const name = labelName(row);
  // Keyboard emoji presentation has terminal-dependent width (xterm renders ⌨️ as one cell while Bun counts two).
  // Force its text presentation and explicitly pad it to two cells, keeping drawing and hitboxes aligned.
  const icon = paneEmoji(row);
  const emoji = icon === '⌨️' ? '⌨︎ ' : icon;
  return `${row.spaceCoordinator ? '⭐ ' : ''}${emoji} ${row.remote ? `⇄${row.remote} ` : ''}${name}`;
};

/** The one glyph a tab carries after its name: down host ✕, exited or failed 🔴, waiting on a person 🟡, stalled ⏸; none otherwise. */
const tabStatusGlyph = (row: SpaceTabRow): string =>
  row.stale ? UNREACHABLE_MARK : row.state === 'exited' || row.state === 'failed' ? STATUS.failed.mark
    : row.state === 'blocked' ? STATUS.blocked.mark : row.stalled ? STATUS.stalled.mark : '';

/** A tab in three parts, so a narrow row can cut the name and keep the ⭐ and the status glyph. */
const tabParts = (row: SpaceTabRow, subagentBadge?: string): { head: string; name: string; tail: string } => {
  const glyph = tabStatusGlyph(row);
  const downHost = row.stale && row.remote ? `⇄${row.remote}` : '';
  // ELS-POD-TAB: «[pod]» badges the tab row right after the name (the 📦 emoji stays in the dropdown — WHAT the pane
  // runs; «[pod]» is WHERE, a pod place under the host), inside the name part so a narrow row cuts it as the name gives way.
  return {
    head: `${TAB_PAD}${row.spaceCoordinator ? '⭐ ' : ''}`,
    name: `${downHost ? `${downHost} ` : ''}${labelName(row).toUpperCase()}${row.remote && !downHost ? ` ${remoteMark()}` : ''}${row.place?.runtime === 'pod' ? ` ${POD_BADGE}` : ''}`,
    tail: `${row.ceoBadge ? ` ${CEO_CROWN_BADGE}` : ''}${row.master ? ` ${masterBadge(row)}` : ''}${subagentBadge ? ` ${subagentBadge}` : ''}${glyph ? ` ${glyph}` : ''}${TAB_PAD}`,
  };
};

/** A tab drawn into `room` cells: the name gives way first; ⭐, the status glyph and the padding stay while they fit at all. */
const fitTab = ({ head, name, tail }: { head: string; name: string; tail: string }, room: number): string => {
  const nameRoom = room - Bun.stringWidth(head) - Bun.stringWidth(tail);
  return nameRoom >= 0 ? head + clipCells(name, nameRoom) + tail : fitCells(head + name + tail, room);
};

/** ELS-SCROLL-MOUSE: the tab row's overflow words — «‹ n more » before the first shown tab, « n more ›» after the last. */
export const tabsBefore = (n: number): string => `‹ ${n} more `;
export const tabsAfter = (n: number): string => ` ${n} more ›`;
export const TAB_WORDS_FROM = 40;

/** The selected workspace's panes as tabs; the focused one in reverse video. Overflow shows «‹ n more» / «n more ›»
 *  (click or wheel scrolls); `firstTab` = a scrolled row's first tab, else the row keeps the focused tab in view. */
function colorizeSubagentHeaderLine(text: string, color: SubagentStatusColor, width: number): string {
  const cell = fitCells(text, width);
  if (color === 'red') return `\u001b[31m${cell}\u001b[39m`;
  if (color === 'green') return `\u001b[32m${cell}\u001b[39m`;
  if (color === 'yellow') return `\u001b[33m${cell}\u001b[39m`;
  return `\u001b[2m${cell}\u001b[22m`;
}

export function buildTabRow(rows: readonly SpaceTabRow[], selectedPane: string | undefined, width: number, firstTab?: number, subagentUx?: SubagentUxProjection, maxHeaderRows?: number): TabRow {
  rows = logicalSpaceRows(rows);
  const chosen = selectedSpace(rows, selectedPane);
  const panes = rows.filter((row) => row.wsId === chosen && !row.capsuleHeadless);
  if (panes.length === 0 || width < 3) return { tabs: [] };
  // ELS-REMOTE-MARKER: a tab of a host that is down keeps its «✕» (unreachable is not a status dot).
  const labels = panes.map((row) => {
    const group = subagentUx?.parentGroup(row.pane);
    const parts = tabParts(row, group?.badgeText || undefined);
    return { pane: row.pane, parts, text: parts.head + parts.name + parts.tail };
  });
  const cells = (text: string) => Bun.stringWidth(text);
  const chosenAt = Math.max(0, labels.findIndex((label) => label.pane === selectedPane));
  const total = labels.reduce((sum, label) => sum + cells(label.text) + cells(TAB_SEP), 0) + cells(NEW_TAB);
  // A narrow row (under TAB_WORDS_FROM cells) keeps the bare «‹» / «›» so the focused tab is not eaten by the words.
  const words = width >= TAB_WORDS_FROM;
  const before = (n: number): string => words ? tabsBefore(n) : '‹';
  const after = (n: number): string => words ? tabsAfter(n) : '›';
  const lay = (first: number) => {
    const line0 = first > 0 ? before(first) : '';
    let line = line0;
    const prev = first > 0 ? { from: 0, to: cells(line0) } : undefined;
    const tabs: { from: number; to: number; pane: string }[] = [];
    let last = first - 1;
    for (let at = first; at < labels.length; at++) {
      const piece = labels[at]!.text + TAB_SEP;
      const reserve = at < labels.length - 1 ? cells(after(labels.length - 1 - at)) : cells(NEW_TAB);
      if (cells(line) + cells(piece) + reserve > width) break;
      tabs.push({ from: cells(line), to: cells(line) + cells(labels[at]!.text), pane: labels[at]!.pane });
      line += piece;
      last = at;
    }
    return { line, prev, tabs, last };
  };
  let first = total > width ? Math.max(0, Math.min(labels.length - 1, Math.floor(firstTab ?? 0))) : 0;
  let laid = lay(first);
  if (total > width && firstTab === undefined) while (first < chosenAt && !laid.tabs.some((tab) => tab.pane === labels[chosenAt]!.pane)) laid = lay(++first);
  let { line } = laid;
  const { tabs, prev } = laid;
  const last = laid.last;
  let plus: { from: number; to: number } | undefined;
  let next: { from: number; to: number } | undefined;
  // 출처: #38438 review must[1] — the selected tab alone can be wider than the row: clip it instead of dropping it,
  // so a long title in a narrow row still shows the tab's visible part and keeps its click range (start column, width).
  if (tabs.length === 0 && first < labels.length) {
    const room = width - cells(line);
    if (room > 0) {
      const text = fitTab(labels[first]!.parts, room);
      tabs.push({ from: cells(line), to: cells(line) + Math.min(cells(text), room), pane: labels[first]!.pane });
      line += fitCells(text, room);
    }
  } else if (last < labels.length - 1) {
    const more = after(labels.length - 1 - last);
    const word = cells(line) + cells(more) <= width ? more : '›';
    next = { from: width - cells(word), to: width };       // pinned to the row's right end
    line = fitCells(line, next.from) + word;
  }
  else { plus = { from: cells(line), to: cells(line) + cells(NEW_TAB) }; line += NEW_TAB; }
  const focused = tabs.find((tab) => tab.pane === selectedPane);
  const plain = fitCells(line, width);
  // ELS-FIRST-RUN-LIVE-PANE: an exited pane's tab is dimmed (it stays; nothing closes it on its own).
  const exited = new Set(panes.filter((row) => row.state === 'exited').map((row) => row.pane));
  const marks = [
    ...tabs.filter((tab) => exited.has(tab.pane)).flatMap((tab) => [{ at: tab.from, text: DIM_ON }, { at: tab.to, text: DIM_OFF }]),
    ...tabs.flatMap((tab) => [{ at: tab.from, text: tab === focused ? TAB_ACTIVE_ON : TAB_INACTIVE_ON }, { at: tab.to, text: TAB_OFF }]),
  ];
  const headerData = selectedPane ? subagentUx?.parentTabHeader(selectedPane) : null;
  let subagentHeaderLines: string[] | undefined;
  let subagentHeaderHits: { yOffset: number; pane: string }[] | undefined;
  if (headerData && headerData.rows.length > 0 && (maxHeaderRows === undefined || maxHeaderRows >= 1)) {
    const cap = maxHeaderRows !== undefined ? Math.floor(maxHeaderRows) : undefined;
    // Badge row occupies line 0; child rows get remaining capacity, summarizing excess rows into "+N more subagents".
    const maxChildSlots = cap !== undefined ? Math.max(0, cap - 1) : headerData.rows.length;
    const truncated = headerData.rows.length > maxChildSlots && maxChildSlots >= 1;
    const shownCount = truncated ? Math.max(0, maxChildSlots - 1) : Math.min(headerData.rows.length, maxChildSlots);
    const visibleChildren = headerData.rows.slice(0, shownCount);
    const hiddenCount = headerData.rows.length - visibleChildren.length;
    const summaryText = hiddenCount > 0 && maxChildSlots === 0
      ? ` ${headerData.badgeText} (+${hiddenCount} ${hiddenCount === 1 ? 'subagent' : 'subagents'})`
      : ` ${headerData.badgeText}`;
    subagentHeaderLines = [
      fitCells(summaryText, width),
      ...visibleChildren.map((r) => colorizeSubagentHeaderLine(`   ${r.text}`, r.color, width)),
      ...(hiddenCount > 0 && maxChildSlots >= 1
        ? [colorizeSubagentHeaderLine(`   +${hiddenCount} more ${hiddenCount === 1 ? 'subagent' : 'subagents'}`, 'dim', width)]
        : []),
    ];
    subagentHeaderHits = visibleChildren.map((r, idx) => ({ yOffset: idx + 1, pane: r.spectatorPaneId }));
  }
  return {
    line: marks.length > 0 ? markCells(plain, marks) : plain,
    tabs,
    ...(plus ? { plus } : {}),
    first,
    count: labels.length,
    ...(prev ? { prev } : {}),
    ...(next ? { next } : {}),
    ...(subagentHeaderLines ? { subagentHeaderLines } : {}),
    ...(subagentHeaderHits ? { subagentHeaderHits } : {}),
  };
}

/** The panes in the order the dropdown lists them (spaces in first-seen order, each space's tabs together). */
export const dropdownOrder = (rows: readonly SpaceTabRow[]): string[] => spacesOf(logicalSpaceRows(rows)).flatMap((space) => space.panes.map((row) => row.pane));

export type DropdownTarget = { readonly pane: string } | { readonly ws: string };
type EmptyDropdownSpace = { readonly wsId: string; readonly name: string; readonly remote?: string; readonly stale?: boolean };
const sameTarget = (a: DropdownTarget | undefined, b: DropdownTarget | undefined): boolean =>
  !!a && !!b && ('pane' in a ? 'pane' in b && a.pane === b.pane : 'ws' in b && a.ws === b.ws);

/** Empty coordinator workspaces are targets in their own right, not synthetic panes. */
function dropdownLines(listed: readonly SpaceTabRow[], empty: readonly EmptyDropdownSpace[]): { text: string; target?: DropdownTarget }[] {
  const lines: { text: string; target?: DropdownTarget }[] = [];
  const rows = logicalSpaceRows(listed);
  const pending = empty.filter((space) => !listed.some((row) => row.wsId === space.wsId) && !rows.some((row) => row.wsId === space.wsId));
  const hosts = new Set<string>();
  const addEmpty = (space: EmptyDropdownSpace): void => {
    lines.push({ text: `  ⭐ ${space.name}${space.stale ? ` ${UNREACHABLE_MARK}` : ''}`, target: { ws: space.wsId } });
  };
  for (const space of pending.filter((space) => !space.remote)) addEmpty(space);
  const addHost = (host: string | undefined): void => {
    if (!host || hosts.has(host)) return;
    hosts.add(host);
    for (const space of pending.filter((entry) => entry.remote === host)) addEmpty(space);
  };
  for (const space of spacesOf(rows)) {
    addHost(space.panes[0]?.remote);
    lines.push({ text: `${DIM_ON} ${space.panes.some((row) => row.role === 'coordinator') ? '⭐ ' : ''}${space.name}${DIM_OFF}` });
    for (const row of space.panes) lines.push({ text: `  ${remoteLabel(row)} ${markOf([row])}`, target: { pane: row.pane } });
  }
  for (const space of pending) addHost(space.remote);
  return lines;
}
export const dropdownTargets = (rows: readonly SpaceTabRow[], empty: readonly EmptyDropdownSpace[]): DropdownTarget[] =>
  dropdownLines(rows, empty).flatMap((line) => line.target ? [line.target] : []);

export interface TabDropdown {
  readonly line: string;
  readonly list: readonly string[];
  readonly hits: readonly ({ readonly y: number } & DropdownTarget)[];
}

/** ELS-NARROW-TAB-DROPDOWN: window the list around the selected pane or empty workspace. */
export function buildTabDropdown(rows: readonly SpaceTabRow[], selectedPane: string | undefined, cursor: string | undefined, width: number, maxLines: number,
  empty: readonly EmptyDropdownSpace[] = [], selectedEmpty?: string, emptyCursor?: string): TabDropdown {
  const now = rows.find((row) => row.pane === selectedPane) ?? rows[0];
  const currentEmpty = empty.find((space) => space.wsId === selectedEmpty);
  const target: DropdownTarget | undefined = emptyCursor !== undefined ? { ws: emptyCursor } : cursor !== undefined ? { pane: cursor } : undefined;
  const lines = dropdownLines(rows, empty);
  const at = Math.max(0, lines.findIndex((line) => sameTarget(line.target, target)));
  const start = lines.length <= maxLines ? 0 : Math.max(0, Math.min(at - Math.floor(maxLines / 2), lines.length - maxLines));
  const shown = lines.slice(start, start + maxLines);
  // The narrow header is the tab row in one tab: the same rule (cut the name, keep ⭐ · glyph · padding), with room left for « ▾».
  const upper = currentEmpty ? ` ⭐ ${currentEmpty.name} ` : now ? fitTab(tabParts(now), Math.max(0, width - 2)) : '';
  return {
    line: upper ? markCells(fitCells(`${upper} ▾`, width), [{ at: 0, text: TAB_ACTIVE_ON }, { at: Bun.stringWidth(clipCells(upper, width)), text: TAB_OFF }]) : fitCells('▾', width),
    list: shown.map((line) => sameTarget(line.target, target) ? `${FOCUS_ON}${fitCells(line.text, width)}${FOCUS_OFF}` : fitCells(line.text, width)),
    hits: shown.flatMap((line, index) => line.target ? [{ y: index + 2, ...line.target }] : []),
  };
}
