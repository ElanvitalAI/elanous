// DESKTOP-HAND-TAB — the desktop Agents tab's rows over the hand ledger's §1d event column.
// S: the tab reads the federated `els ls` answer (agentsListView) — els state, one snapshot per call.
// C: HAND-CONTRACT §4 already records every hand execution as §1d events in the world ledger
//    (src/kit/hand-ledger); a second state source would drift from that ledger.
// Q: how does the same screen keep the same rows while reading only hand ledger events?
// A: one pure function over projectHandLedger's replay — sessions → the same AgentsListView wire shape
//    (same words · marks · asking/exited rules as the els path). Identities are the ledger's own
//    (pane = sessionId · seat = hand). Two fields stay els-side in this slice and the tests pin them as
//    such: the mail badge (✉N — unread mail is els state, the hand-effect els-badge rows land later) and
//    federated remote rows (host reach is els state; this host's hand column is local-only).
import { projectHandLedger, type HandLedgerProjection, type HandSessionProjection } from '../kit/hand-ledger/index.js';
import type { AgentsListAction, AgentsListHost, AgentsListRow, AgentsListView } from './agents-list-view.js';
import { STATUS, type StatusWord } from './status-vocab.js';
import { TAB_MENU_ACTIONS } from './tab-badge.js';
import { tabMenuDoorRequest } from './migrate-door.js';

export interface AgentsHandViewOptions {
  /** This host's name (elsHostName() at the route layer) — every hand session row is local. */
  readonly localHost: string;
}

const STOP_SPEC = TAB_MENU_ACTIONS.find((spec) => spec.action === 'stop');

/**
 * Row visuals of one hand session, under the els row's rules (status-vocab words · the dim exited row):
 * - word: session broken → failed · running → working · open/idle → idle (SEAT-STATE-ENUM words).
 * - a terminal receipt on the last turn makes the exited row, exactly like the els stopped pane: the dim
 *   «idle ⚪» word for completed/interrupted/cancelled (the pane's own last word is not in the §1d column)
 *   and «failed 🔴» for failed.
 * - asking: any turn still holding an open request (request.opened without its resolved) — ✋, cleared
 *   once the row is exited (same rule as the els path).
 */
function handRowVisual(s: HandSessionProjection): { word: StatusWord; activity: string; attention: string; asking: boolean; exited: boolean } {
  const turns = Object.values(s.turns);
  // An open request is the session's ask: it outlives the turn receipt (the person answers in the
  // terminal after the CLI turn already closed), so the exited rule below — not turn scoping —
  // is what keeps the ✋ visible until the ask is answered.
  const asking = turns.some((t) => t.openRequests.length > 0);
  const last = turns.length > 0 ? turns[turns.length - 1]! : null;
  const terminal = last?.receipt ? last.receipt.status : null;
  const exited = terminal !== null && !(asking && terminal !== 'failed');
  const word: StatusWord = s.state === 'broken' || terminal === 'failed' ? 'failed' : s.state === 'running' ? 'working' : 'idle';
  const activity = STATUS[word].mark;
  return { word, activity, attention: asking && !exited ? '✋' : '', asking: asking && !exited, exited };
}

/** The desktop Agents list of one hand ledger replay (src/kit/hand-ledger). Pure: the same column gives the same view. */
export function agentsHandView(projection: HandLedgerProjection, opts: AgentsHandViewOptions): AgentsListView {
  const hosts: AgentsListHost[] = [{ name: opts.localHost, reach: 'local', badge: '' }];
  const agents: AgentsListRow[] = Object.keys(projection.sessions).sort().map((sessionId) => {
    const s = projection.sessions[sessionId]!;
    const visual = handRowVisual(s);
    const actions: AgentsListAction[] = [];
    if (!visual.exited) {
      const door = STOP_SPEC ? tabMenuDoorRequest(STOP_SPEC, s.hand) : undefined;
      if (door?.ok) actions.push({ kind: 'stop', request: door.request });
      if (visual.asking) actions.push({ kind: 'approve', via: 'owner-key' }, { kind: 'reject', via: 'owner-key' });
    }
    return { pane: sessionId, host: opts.localHost, reach: 'local', seat: s.hand, title: s.hand,
      word: visual.word, activity: visual.activity, attention: visual.attention, asking: visual.asking,
      unread: 0, exited: visual.exited, stale: false, actions };
  });
  return { hosts, agents, counts: { live: agents.filter((row) => !row.exited).length, asking: agents.filter((row) => row.asking).length,
    unread: 0, stale: 0, down: 0 } };
}

/** DESKTOP-HAND-TAB route helper: one hand-ledger event column → the Agents answer (status 200 always: the ledger is the source). */
export function agentsHandAnswer(events: readonly unknown[], localHost: string): AgentsListView {
  return agentsHandView(projectHandLedger(events as Parameters<typeof projectHandLedger>[0]), { localHost });
}
