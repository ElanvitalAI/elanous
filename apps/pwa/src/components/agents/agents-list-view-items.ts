// DESKTOP-AGENTS-ROUTE · the Agents screen's render as one pure function: slice 1's model (GET /v1/els/agents) → view items.
// No second list logic here: rows, order, badges, marks and stop modes are the model's; this file only decides what each
// row shows (marks · title · greyed) and which buttons it carries. The wire shape is typed structurally (the model lives in
// src/els/agents-list-view.ts — not imported, so the PWA bundle and its tsc never pull the els graph in).

/** The slice 1 model as the wire carries it (src/els/agents-list-view.ts AgentsListView). */
export interface AgentsWireView {
  readonly hosts: readonly { readonly name: string; readonly reach: 'local' | 'up' | 'down'; readonly badge: string }[];
  readonly agents: readonly {
    readonly pane: string;
    readonly host: string;
    readonly reach: 'local' | 'up' | 'down';
    readonly seat?: string;
    readonly title: string;
    readonly activity: string;
    readonly attention: string;
    readonly asking: boolean;
    readonly unread: number;
    readonly exited: boolean;
    readonly stale: boolean;
    readonly wipCount?: number;
    readonly subagentBadge?: string;
    readonly subagents?: readonly {
      readonly workerId: string;
      readonly goal: string;
      readonly state: string;
      readonly color: 'green' | 'red' | 'yellow' | 'dim';
      readonly currentTool: string | null;
      readonly elapsedText: string;
      readonly tier: string;
      readonly collapsed: boolean;
      readonly line: string;
      readonly spectatorPaneId: string;
      readonly resultSummary?: string;
      readonly failureReason?: string;
    }[];
    readonly actions: readonly (
      | { readonly kind: 'stop'; readonly request: { readonly mode?: string } }
      | { readonly kind: 'approve' | 'reject'; readonly via: 'owner-key' }
      | { readonly kind: 'approve' | 'reject'; readonly via: 'card'; readonly approvalId: string; readonly expiresAt: number; readonly title: string }
    )[];
  }[];
  readonly counts: { readonly live: number; readonly asking: number; readonly unread: number; readonly stale: number; readonly down: number };
}

export const ANSWER_NOTE = 'Answer this approval in its terminal';
export const STOP_SENT = 'Stop requested';
export const STOP_FAILED = 'Could not stop this agent';
export const ANSWER_APPROVED = 'Approved';
export const ANSWER_REJECTED = 'Rejected';
export const ANSWER_EXPIRED = 'This approval has expired';
export const ANSWER_FAILED = 'Could not answer this approval';

/** What the answer door said, as one line for a person. */
export function answerNotice(outcome: { ok: boolean; code?: string; answeredOn?: string; approved?: boolean | null }, decision: 'approve' | 'reject'): string {
  if (outcome.ok) return decision === 'approve' ? ANSWER_APPROVED : ANSWER_REJECTED;
  if (outcome.code === 'already-answered') {
    if (outcome.answeredOn === 'closed') return 'This approval was closed in its terminal';
    const where = outcome.answeredOn === 'tui' ? 'in its terminal' : outcome.answeredOn ? `on ${outcome.answeredOn}` : 'elsewhere';
    return `Already answered ${where}`;
  }
  if (outcome.code === 'expired') return ANSWER_EXPIRED;
  if (outcome.code === 'remote-answer') return 'Answer this approval on its host';
  return ANSWER_FAILED;
}

export interface AgentsSubagentItem {
  readonly workerId: string;
  readonly line: string;
  readonly color: 'green' | 'red' | 'yellow' | 'dim';
  readonly collapsed: boolean;
  readonly state: string;
  readonly failureReason?: string;
  readonly spectatorPaneId: string;
}

export interface AgentsHostItem { readonly key: string; readonly label: string; readonly down: boolean }
export interface AgentsRowItem {
  readonly key: string;
  /** activity dot + attention (✋ · ✉N · ⏳), as seatMarks gave them. */
  readonly marks: string;
  readonly label: string;
  readonly host: string;
  /** Stale history of a down host, or an exited pane: drawn greyed. */
  readonly muted: boolean;
  readonly wipCount?: number;
  readonly subagentBadge?: string;
  readonly subagents?: readonly AgentsSubagentItem[];
  /** The stop the model offers (mode required by the door) — local rows only: the Nexus stop door drives this host's els;
   *  a remote row's stop is refused there (409 remote-stop), so no button is drawn for it. */
  readonly stop?: { readonly pane: string; readonly mode: string };
  /** Approve/reject with no card (owner key only): shown disabled with this note. */
  readonly answerNote?: string;
  /** The row's open approval card: Approve/Reject answer it by id (local rows only). */
  readonly answer?: { readonly pane: string; readonly approvalId: string; readonly title: string };
}
export interface AgentsViewItems {
  readonly hosts: readonly AgentsHostItem[];
  readonly rows: readonly AgentsRowItem[];
  readonly summary: string;
}

type WireAction = AgentsWireView['agents'][number]['actions'][number];
type CardAnswer = Extract<WireAction, { readonly via: 'card' }>;
const isCardAnswer = (action: WireAction): action is CardAnswer => action.kind === 'approve' && 'via' in action && action.via === 'card';

export function agentsViewItems(view: AgentsWireView): AgentsViewItems {
  const hosts = view.hosts.map((host) => ({ key: host.name, label: host.badge ? `${host.name} ${host.badge}` : host.name, down: host.reach === 'down' }));
  const rows = view.agents.map((row) => {
    const stop = row.actions.find((action) => action.kind === 'stop');
    const mode = stop && stop.kind === 'stop' && row.reach === 'local' ? stop.request.mode : undefined;
    const card = row.reach === 'local' ? row.actions.find(isCardAnswer) : undefined;
    const answers = row.actions.some((action) => action.kind === 'approve' || action.kind === 'reject');
    return {
      key: `${row.host}\u0000${row.pane}`,
      marks: `${row.activity}${row.attention}`,
      label: row.seat ? `${row.seat} · ${row.title}` : row.title,
      host: row.host,
      muted: row.stale || row.exited,
      ...(row.wipCount !== undefined ? { wipCount: row.wipCount } : {}),
      ...(row.subagentBadge ? { subagentBadge: row.subagentBadge } : {}),
      ...(row.subagents && row.subagents.length > 0
        ? {
            subagents: row.subagents.map((s) => ({
              workerId: s.workerId,
              line: s.line,
              color: s.color,
              collapsed: s.collapsed,
              state: s.state,
              ...(s.failureReason ? { failureReason: s.failureReason } : {}),
              spectatorPaneId: s.spectatorPaneId,
            })),
          }
        : {}),
      ...(mode ? { stop: { pane: row.pane, mode } } : {}),
      ...(card ? { answer: { pane: row.pane, approvalId: card.approvalId, title: card.title } } : answers ? { answerNote: ANSWER_NOTE } : {}),
    };
  });
  const { live, asking, unread, stale, down } = view.counts;
  const summary = [`live ${live}`, asking ? `✋${asking}` : '', unread ? `✉${unread}` : '', stale ? `stale ${stale}` : '', down ? `down ${down}` : '']
    .filter(Boolean).join(' · ');
  return { hosts, rows, summary };
}
