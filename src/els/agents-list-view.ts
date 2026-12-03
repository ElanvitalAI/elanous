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
//   수복과 인계 — stop goes only through the control door request (mode «quit», no bypass); approve/reject carry the pane's open
//              approval card id when this host has one (APPROVAL-ONE-CARD-MANY-SURFACES · answered by id through the Nexus
//              answer door), else they stay owner-key actions (answer in that terminal) — nothing is sent from here.
import { hostReachVerdict, parsePaneRows, parseRemoteRows, UNREACHABLE_MARK, type PaneRow } from './attach-view.js';
import type { HostReach } from './federation.js';
import { tabMenuDoorRequest, type DoorRequest } from './migrate-door.js';
import { agentPanelRows, effectiveSeatMarks, logicalSpaceRows, withCommands } from './space-tabs-view.js';
import { TAB_MENU_ACTIONS } from './tab-badge.js';
import type { StatusWord } from './status-vocab.js';
import type { SubagentStatusColor, SubagentUxProjection } from '../nexus/worker-registry/subagent-ux.js';

export interface AgentsListHost { readonly name: string; readonly reach: HostReach; readonly badge: string }

export type AgentsListAction =
  | { readonly kind: 'stop'; readonly request: DoorRequest }
  /** An open approval card for this pane (APPROVAL-ONE-CARD-MANY-SURFACES): the desktop answers the card by id, once. */
  | { readonly kind: 'approve' | 'reject'; readonly via: 'card'; readonly approvalId: string; readonly expiresAt: number; readonly title: string }
  /** No card (an agent CLI that opens none · a remote host's pane): only the owner key in that terminal answers. */
  | { readonly kind: 'approve' | 'reject'; readonly via: 'owner-key' };

export interface AgentsListSubagentRow {
  readonly workerId: string;
  readonly goal: string;
  readonly state: string;
  readonly color: SubagentStatusColor;
  readonly currentTool: string | null;
  readonly elapsedText: string;
  readonly tier: string;
  readonly collapsed: boolean;
  readonly line: string;
  readonly spectatorPaneId: string;
  readonly resultSummary?: string;
  readonly failureReason?: string;
}

export interface AgentsListRow {
  readonly pane: string;
  readonly host: string;
  /** HND-ONE-SPACE (대표 12-02): the logical space (msb1's and minim5's HND hands both read «HND») — the host is `host`, not a space. */
  readonly space?: string;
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
  /** SUBAGENT-WORKING-UX: parent WIP count (>0 when subagents are active even if parent waits), badge & rows from Worker Registry. */
  readonly wipCount?: number;
  readonly subagentBadge?: string;
  readonly subagents?: readonly AgentsListSubagentRow[];
}

export interface AgentsListView {
  readonly hosts: readonly AgentsListHost[];
  readonly agents: readonly AgentsListRow[];
  readonly counts: { readonly live: number; readonly asking: number; readonly unread: number; readonly stale: number; readonly down: number };
}

export interface AgentsListOptions {
  /** The previous view's rows: those of a host now down are kept, marked stale (as the attach app keeps them). */
  readonly lastKnown?: readonly AgentsListRow[];
  /** This host's open approval cards by pane id (FileApprovalCardStore.openByPane) — local rows only. */
  readonly cards?: ReadonlyMap<string, { readonly approvalId: string; readonly expiresAt: number; readonly title: string }>;
  /** SUBAGENT-WORKING-UX: canonical Worker Registry projection shared across all 4 UX surfaces. */
  readonly subagentUx?: SubagentUxProjection;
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

function actionsOf(row: PaneRow, asking: boolean, cards: AgentsListOptions['cards']): AgentsListAction[] {
  const out: AgentsListAction[] = [];
  const door = STOP_SPEC ? tabMenuDoorRequest(STOP_SPEC, row.seat ?? row.workspace) : undefined;
  if (door?.ok) out.push({ kind: 'stop', request: door.request });
  // A card is keyed by THIS host's pane id: a remote row (row.remote) never joins a local card.
  const card = row.remote ? undefined : cards?.get(row.pane);
  if (card) out.push(...(['approve', 'reject'] as const).map((kind) => ({ kind, via: 'card' as const, approvalId: card.approvalId, expiresAt: card.expiresAt, title: card.title })));
  else if (asking && row.seatState === 'WAITING_APPROVAL') out.push({ kind: 'approve', via: 'owner-key' }, { kind: 'reject', via: 'owner-key' });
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
  const shown = logicalSpaceRows(withCommands([...parsePaneRows(local), ...parseRemoteRows(fedListJson)], local));
  const agents: AgentsListRow[] = agentPanelRows(shown.map((row) => ({ row })), shown).map(({ entry: { row }, exited }) => {
    const subGroup = opts.subagentUx?.parentGroup(row.pane);
    const { marks, word } = effectiveSeatMarks(row, subGroup);
    const asking = marks.needsPerson;
    const subagents: AgentsListSubagentRow[] | undefined = subGroup && subGroup.children.length > 0
      ? subGroup.children.map((c) => ({
          workerId: c.workerId,
          goal: c.goal,
          state: c.state,
          color: c.color,
          currentTool: c.currentTool,
          elapsedText: c.elapsedText,
          tier: c.tier,
          collapsed: c.collapsed,
          line: c.line,
          spectatorPaneId: c.spectatorPaneId,
          ...(c.resultSummary ? { resultSummary: c.resultSummary } : {}),
          ...(c.failureReason ? { failureReason: c.failureReason } : {}),
        }))
      : undefined;
    return { pane: row.pane, host: row.remote ?? localHost, space: row.remoteSpace ?? row.workspace.replace(/^⇄\S+ /u, ''), reach: row.remote ? 'up' as const : 'local' as const, ...(row.seat ? { seat: row.seat } : {}),
      title: row.title, word, activity: marks.activity, attention: marks.attention, asking, unread: row.unread ?? 0,
      exited, stale: false, actions: exited ? [] : actionsOf(row, asking, opts.cards),
      ...(subGroup ? { wipCount: subGroup.wipCount, ...(subGroup.badgeText ? { subagentBadge: subGroup.badgeText } : {}), ...(subagents ? { subagents } : {}) } : {}) };
  });
  const down = new Set(hosts.filter((host) => host.reach === 'down').map((host) => host.name));
  const freshHosts = new Set(agents.map((row) => row.host));
  const stale: AgentsListRow[] = (opts.lastKnown ?? []).filter((row) => down.has(row.host) && !freshHosts.has(row.host))
    .map((row) => ({ ...row, reach: 'down' as const, stale: true, asking: false, attention: '', actions: [] }));
  const all = [...agents, ...stale];
  return { hosts, agents: all, counts: { live: agents.filter((row) => !row.exited).length, asking: agents.filter((row) => row.asking).length,
    unread: agents.reduce((sum, row) => sum + row.unread, 0), stale: stale.length, down: down.size } };
}
