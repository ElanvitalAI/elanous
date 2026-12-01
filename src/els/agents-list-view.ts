// DESKTOP-AGENTS-LIST (slice 1) — the desktop «Agents» list as one pure model over a federated `els ls` answer.
// S: the desktop needs the agents list the TUI side panel already draws — hosts (local · up · down), who is working, who asks a
//    person, unread mail. C: a second list (own parsing, own host rule, own stop path) would drift from the ledger and the panel.
// Q: how does the desktop get the same rows without a new list? A: compose the existing els pieces only — parsePaneRows /
//    parseRemoteRows → withCommands → agentPanelRows (rows), seatMarks (✋ · ✉N), hostReachVerdict (host down «✕»),
//    TAB_MENU_ACTIONS stop → tabMenuDoorRequest (mode required). No OS branch (mac/Windows one line), no server, no door here.
// 세 얼굴:
//   관측 — every row and badge is read from the federated answer's codes (status · unreadMail · hosts[].reach), never a screen.
//   판단 근거 — asking = seatMarks needsPerson (graphs/policies/seat-marks.yaml); down = hostReachVerdict (the attach app's rule);
//              the rows are agentPanelRows' rows, in its order (no duplicate list).
//   수복과 인계 — stop goes only through the control door request (mode «quit», no bypass); approve/reject are shown on asking
//              rows as owner-key actions and handed to the later DESKTOP-AGENTS-ANSWER door — nothing is sent from here.
import { hostReachVerdict, parsePaneRows, parseRemoteRows, UNREACHABLE_MARK, wordOfState, type PaneRow } from './attach-view.js';
import type { HostReach } from './federation.js';
import { tabMenuDoorRequest, type DoorRequest } from './migrate-door.js';
import { seatMarks } from './seat-marks.js';
import { agentPanelRows, markInput, withCommands } from './space-tabs-view.js';
import { TAB_MENU_ACTIONS } from './tab-badge.js';
import type { StatusWord } from './status-vocab.js';

export interface AgentsListHost { readonly name: string; readonly reach: HostReach; readonly badge: string }

export type AgentsListAction =
  | { readonly kind: 'stop'; readonly request: DoorRequest }
  /** Owner-key path only (DESKTOP-AGENTS-ANSWER): no door request exists for it in this model. */
  | { readonly kind: 'approve' | 'reject'; readonly via: 'owner-key' };

export interface AgentsListRow {
  readonly pane: string;
  readonly host: string;
  readonly reach: HostReach;
  readonly seat?: string;
  readonly title: string;
  readonly word: StatusWord;
  /** seatMarks: activity dot and attention mark (✋ · ✉N · ⏳ · ''). */
  readonly activity: string;
  readonly attention: string;
  readonly asking: boolean;
  readonly unread: number;
  /** agentPanelRows' «⏹ SEAT exited» row. */
  readonly exited: boolean;
  /** Last known row of a host now reported down (ELS-REMOTE-MARKER) — never live, no actions. */
  readonly stale: boolean;
  readonly actions: readonly AgentsListAction[];
}

export interface AgentsListView {
  readonly hosts: readonly AgentsListHost[];
  readonly agents: readonly AgentsListRow[];
  readonly counts: { readonly live: number; readonly asking: number; readonly unread: number; readonly stale: number; readonly down: number };
}

export interface AgentsListOptions {
  /** The previous view's rows: those of a host now down are kept, marked stale (as the attach app keeps them). */
  readonly lastKnown?: readonly AgentsListRow[];
}

const STOP_SPEC = TAB_MENU_ACTIONS.find((spec) => spec.action === 'stop');

/** The local panes of a federated answer as the owner's own `ls` (reach «local»); remote panes are parseRemoteRows' part. */
function localPart(fedListJson: string): string {
  try {
    const parsed = JSON.parse(fedListJson) as { panes?: unknown };
    const panes = Array.isArray(parsed?.panes) ? parsed.panes.filter((row) => row && typeof row === 'object' && (row as { reach?: unknown }).reach === 'local') : [];
    return JSON.stringify({ ...parsed, panes });
  } catch { return '{}'; }
}

function actionsOf(row: PaneRow, asking: boolean): AgentsListAction[] {
  const out: AgentsListAction[] = [];
  const door = STOP_SPEC ? tabMenuDoorRequest(STOP_SPEC, row.seat ?? row.workspace) : undefined;
  if (door?.ok) out.push({ kind: 'stop', request: door.request });
  if (asking && row.seatState === 'WAITING_APPROVAL') out.push({ kind: 'approve', via: 'owner-key' }, { kind: 'reject', via: 'owner-key' });
  return out;
}

/** The desktop Agents list of one federated `els ls` answer. Pure: the same answer gives the same view on every OS. */
export function agentsListView(fedListJson: string, opts: AgentsListOptions = {}): AgentsListView {
  const verdict = hostReachVerdict(fedListJson, new Map(), 1);   // 출처: src/els/attach-app.ts downAfterFailures default — one snapshot, no failure history: down once = down
  let reported: { name?: unknown; reach?: unknown }[] = [];
  try { const hosts = (JSON.parse(fedListJson) as { hosts?: unknown })?.hosts; if (Array.isArray(hosts)) reported = hosts; } catch { reported = []; }
  const reachOf = (name: string): HostReach => {
    const reach = reported.find((host) => host && host.name === name)?.reach;
    return reach === 'local' || reach === 'up' ? reach : 'down';
  };
  const hosts: AgentsListHost[] = (verdict?.order ?? []).map((name) => {
    const reach = verdict?.down.has(name) ? 'down' as const : reachOf(name);
    return { name, reach, badge: reach === 'down' ? UNREACHABLE_MARK : '' };
  });
  const localHost = hosts.find((host) => host.reach === 'local')?.name ?? '';
  const local = localPart(fedListJson);
  const shown = withCommands([...parsePaneRows(local), ...parseRemoteRows(fedListJson)], local);
  const agents: AgentsListRow[] = agentPanelRows(shown.map((row) => ({ row })), shown).map(({ entry: { row }, exited }) => {
    const marks = seatMarks(markInput(row));
    const asking = marks.needsPerson;
    return { pane: row.pane, host: row.remote ?? localHost, reach: row.remote ? 'up' as const : 'local' as const, ...(row.seat ? { seat: row.seat } : {}),
      title: row.title, word: wordOfState(row.state), activity: marks.activity, attention: marks.attention, asking, unread: row.unread ?? 0,
      exited, stale: false, actions: exited ? [] : actionsOf(row, asking) };
  });
  const down = new Set(hosts.filter((host) => host.reach === 'down').map((host) => host.name));
  const freshHosts = new Set(agents.map((row) => row.host));
  const stale: AgentsListRow[] = (opts.lastKnown ?? []).filter((row) => down.has(row.host) && !freshHosts.has(row.host))
    .map((row) => ({ ...row, reach: 'down' as const, stale: true, asking: false, attention: '', actions: [] }));
  const all = [...agents, ...stale];
  return { hosts, agents: all, counts: { live: agents.filter((row) => !row.exited).length, asking: agents.filter((row) => row.asking).length,
    unread: agents.reduce((sum, row) => sum + row.unread, 0), stale: stale.length, down: down.size } };
}
