// DESKTOP-AGENTS-ROUTE (slice 2 of DESKTOP-AGENTS-LIST) — the desktop «Agents» screen's two Nexus doors, thin.
// S: the PWA /app/agents needs the federated agents list and a stop button. C: a second list or a second stop path would drift
//    from the TUI panel and the control ledger. Q: how does Nexus answer without a new list, a new transport or a bypass?
// A: GET  /v1/els/agents      → the federated `els ls` answer (the same createFederation composition `els` and the release loop
//                               use, one socket request per call) rendered by slice 1's agentsListView — the model, never raw panes.
//    POST /v1/els/agents/stop → {pane|seat, mode}: mode required and must be the mode the model offers for that row; the stop then
//                               runs through the ElsControl door (createControl → control-audit.jsonl → interrupt over ctl.sock).
//                               A refusal before the door still writes one audit line (control.ts `audit`, as ElsControl's refusal).
//    POST /v1/els/agents/answer → {pane, approvalId, decision: approve|reject} (APPROVAL-ONE-CARD-MANY-SURFACES · DESKTOP-AGENTS-ANSWER):
//                               the row must be local and carry that card id; the answer goes to the card store's single answer
//                               door (verifier: id · expiry · surface «desktop» · operator attestation · once). Nothing is typed into
//                               the pane — els keeps refusing machine input there (core.ts machineInputRefusal).
// No resident process, no poller: each request asks once. Auth is the caller's (http-server): GET behind the /v1 default gate,
// POST additionally operator-only (op-proxy · owner bearer · temp token) because the door allows a seatless caller (11-23 relax).
import { commandNeedsFinger } from '../../graph-runner/needs-finger.js';
import { gapWords, type FingerGap } from './finger-of-request.js';
import type { FingerQuestion } from '../../auth/finger-proof.js';
import { loadRemoteLsPolicy } from '../../els/remote-ls-policy.js';
import { dirname } from 'node:path';
import { elanousStateRoot } from '../../autopilot/state-paths.js';
import { agentsHandAnswer } from '../../els/agents-hand-view.js';
import { agentsListView, type AgentsListRow, type AgentsListView } from '../../els/agents-list-view.js';
import { readResourceLedger, resourceLedgerPath } from '../../resource-ledger/resource-ledger.js';
import { requestEls } from '../../els/client.js';
import { audit } from '../../els/control.js';
import type { ElsResult } from '../../els/core.js';
import { runElsControl, type ElsControlResult } from '../../els/els-control-tool.js';
import { createFederation } from '../../els/federation.js';
import { withHerdrHost } from '../../els/herdr-host.js';
import { elsHostsPath, fetchHostJson, loadHostRegistry } from '../../els/hosts.js';
import { elsHostName, elsSocketPath } from '../../els/server.js';
import { approvalCardDir, FileApprovalCardStore, isApprovalId, type CardAnswerOutcome } from '../../hitl/store.js';
import type { SubagentUxProjection } from '../worker-registry/subagent-ux.js';

import { ELS_AGENTS_ANSWER_PATH, ELS_AGENTS_PATH, ELS_AGENTS_STOP_PATH } from './rest-route-paths.js';

export { ELS_AGENTS_ANSWER_PATH, ELS_AGENTS_PATH, ELS_AGENTS_STOP_PATH };
// 출처: src/release-loop/checklist-load.ts observeLoadPanes — the same per-host ls timeout for a one-shot federated list

export interface ElsAgentsRouteDeps {
  /** One federated `els ls` answer (createFederation().list() shape). */
  readonly list: () => Promise<ElsResult>;
  /** The ElsControl stop door for one local pane id: createControl → audit → interrupt. */
  readonly stop: (pane: string) => Promise<ElsControlResult>;
  /** One audit line for a refusal before the door (control.ts `audit` into `<state>/els/control-audit.jsonl`). */
  readonly refuse: (entry: Record<string, unknown>) => void;
  /** This host's approval card store (`<state>/hitl/cards`): open cards by pane, and the single answer door. */
  readonly cards?: Pick<FileApprovalCardStore, 'openByPane' | 'answer' | 'card'>;
  /** SUBAGENT-WORKING-UX: canonical Worker Registry projection shared across all 4 UX surfaces. */
  readonly subagentUx?: () => SubagentUxProjection | undefined;
  /** DESKTOP-HAND-TAB: this host's hand ledger §1d column (resource-ledger events). When it carries hand
   *  events the Agents tab reads THIS column (agentsHandAnswer) — els state is the fallback for a host
   *  whose ledger has no hand sessions yet (today's behaviour preserved for shells-only hosts). */
  readonly handEvents?: () => readonly unknown[];
}

export interface ElsAgentsAnswer { readonly status: number; readonly body: unknown }

/** The production wiring: the existing els client (`requestEls` over the owner socket) and the existing ElsControl door. */
export function defaultElsAgentsDeps(stateRoot: string = elanousStateRoot()): ElsAgentsRouteDeps {
  const socketPath = elsSocketPath(stateRoot);
  const stateDir = dirname(socketPath);
  return {
    list: () => {
      const hosts = withHerdrHost({ registry: loadHostRegistry(elsHostsPath(stateRoot)), fetchJson: (host, path) => fetchHostJson(host, path, loadRemoteLsPolicy().timeoutMs) });
      return createFederation({ localHost: elsHostName(), askLocal: (request) => requestEls(socketPath, request), ...hosts }).list();
    },
    stop: (pane) => runElsControl({ action: 'stop', pane }, { socketPath, stateDir }),
    refuse: (entry) => audit(stateDir, entry),
    cards: new FileApprovalCardStore(approvalCardDir(stateRoot)),
    handEvents: () => {
      const path = resourceLedgerPath(stateRoot);
      return readResourceLedger(path).filter((event) => event.event === 'hand-event');
    },
  };
}

const str = (value: unknown): string => typeof value === 'string' ? value.trim() : '';

/** The two doors. `lastKnown` keeps the previous answer's rows so a host gone down shows its stale «✕» rows (slice 1 rule). */
export function createElsAgentsRoute(deps: ElsAgentsRouteDeps) {
  let lastKnown: readonly AgentsListRow[] = [];
  const view = async (): Promise<AgentsListView | { readonly problem: string }> => {
    // DESKTOP-HAND-TAB: when this host's hand ledger carries §1d hand events, the tab's read source is the
    // hand ledger column (agentsHandAnswer) — the els federated list stays the fallback for hosts whose
    // ledger has no hand sessions yet (shells-only hosts keep today's behaviour).
    let handRows: AgentsListView | undefined;
    try {
      const events = deps.handEvents?.() ?? [];
      if (events.length > 0) handRows = agentsHandAnswer(events, elsHostName());
    } catch { handRows = undefined; } // a unreadable ledger falls through to the els path (never blanks the tab)
    if (handRows) return handRows;
    let listed: ElsResult;
    try { listed = await deps.list(); }
    catch (error) { return { problem: error instanceof Error ? error.message : String(error) }; }
    if (listed.exitCode !== 0) return { problem: listed.message };
    let cards: ReturnType<FileApprovalCardStore['openByPane']> | undefined;
    try { cards = deps.cards?.openByPane(); } catch { cards = undefined; }
    let subagentUx: SubagentUxProjection | undefined;
    try { subagentUx = deps.subagentUx?.(); } catch { subagentUx = undefined; }
    const answer = agentsListView(listed.message, { lastKnown, ...(cards ? { cards } : {}), ...(subagentUx ? { subagentUx } : {}) });
    lastKnown = answer.agents;
    return answer;
  };
  const refused = (status: number, code: string, reason: string, pane: string, action: 'stop' | 'answer' = 'stop'): ElsAgentsAnswer => {
    deps.refuse({ principal: 'nexus:agents', kind: 'http-token', pane, action, result: 'denied', danger: 'n/a', reason: `${code}: ${reason}`, at: Date.now() });
    return { status, body: { ok: false, code, reason } };
  };
  const CARD_STATUS: Record<Exclude<CardAnswerOutcome, { accepted: true }>['reason'], number> = {
    'invalid-id': 400, 'unknown-card': 404, expired: 410, 'surface-not-allowed': 403, 'not-human': 403, 'already-answered': 409,
  };
  return {
    async list(): Promise<ElsAgentsAnswer> {
      const answer = await view();
      return 'problem' in answer ? { status: 503, body: { error: 'els-unavailable', reason: answer.problem } } : { status: 200, body: answer };
    },
    async stop(body: unknown): Promise<ElsAgentsAnswer> {
      const input = body && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : {};
      const pane = str(input.pane);
      const seat = str(input.seat);
      const mode = str(input.mode);
      const named = pane || (seat ? `seat:${seat}` : '');
      if (!pane && !seat) return refused(400, 'target-required', 'pane or seat is required', '');
      // #38854: the stop door request carries mode (migrate|quit|force); a missing mode is refused (default deny), never defaulted.
      if (!mode) return refused(400, 'mode-required', 'stop needs mode (migrate|quit|force) — a missing mode is refused', named);
      const answer = await view();
      if ('problem' in answer) return refused(503, 'els-unavailable', answer.problem, named);
      const row = answer.agents.find((candidate) => pane ? candidate.pane === pane : candidate.seat === seat);
      const offered = row?.actions.find((action) => action.kind === 'stop');
      if (!row || !offered || offered.kind !== 'stop') return refused(404, 'no-stop', `no live agent row offers stop for ${named}`, named);
      if (offered.request.mode !== mode) return refused(400, 'mode-not-offered', `this row's stop mode is ${offered.request.mode ?? 'none'}, not ${mode}`, row.pane);
      // The ElsControl door resolves panes in this host's journal only; a remote row's stop belongs to that host's own door.
      if (row.reach !== 'local') return refused(409, 'remote-stop', `${row.pane} lives on ${row.host}; stop it on that host`, row.pane);
      const outcome = await deps.stop(row.pane);
      return { status: outcome.ok ? 200 : outcome.allowed ? 502 : 403, body: { ...outcome, pane: row.pane, mode } };
    },
    /** One answer to a pane's approval card. `by` is the operator attestation the http gate already checked (op-proxy ·
     *  owner bearer · temp token) — the card store records it as `desktop:<by>`. */
    async answer(body: unknown, by: string, fingerMissing: (q: FingerQuestion) => FingerGap | null = () => null): Promise<ElsAgentsAnswer> {
      const input = body && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : {};
      const pane = str(input.pane);
      const approvalId = str(input.approvalId);
      const decision = str(input.decision);
      if (!pane) return refused(400, 'target-required', 'pane is required', '', 'answer');
      if (!isApprovalId(approvalId)) return refused(400, 'invalid-id', 'approvalId is not an approval card id', pane, 'answer');
      if (decision !== 'approve' && decision !== 'reject') return refused(400, 'decision-required', 'decision must be approve or reject', pane, 'answer');
      if (!deps.cards) return refused(503, 'cards-unavailable', 'this Nexus has no approval card store', pane, 'answer');
      const answer = await view();
      if ('problem' in answer) return refused(503, 'els-unavailable', answer.problem, pane, 'answer');
      const row = answer.agents.find((candidate) => candidate.pane === pane);
      if (row && row.reach !== 'local') return refused(409, 'remote-answer', `${pane} lives on ${row.host}; answer it on that host`, pane, 'answer');
      if (!row) return refused(404, 'no-row', `no live agent row ${pane}`, pane, 'answer');
      // The card must be THIS pane's (a card id of another pane is refused). An answered card stays readable, so a second
      // answer reaches the store and is refused there with the first answer's record.
      if (deps.cards.card(approvalId)?.pane !== pane) return refused(404, 'unknown-card', `${approvalId} is not an approval card of ${pane}`, pane, 'answer');
      const command = deps.cards.card(approvalId)?.title ?? '';
      const gap = decision === 'approve' && commandNeedsFinger(command) ? fingerMissing({ kind: 'mission', id: approvalId, answer: 'approve', text: command }) : null;
      if (gap) {
        const words = gapWords(gap), said = refused(403, words.error, words.message, pane, 'answer');
        return words.ask ? { ...said, body: { ...(said.body as object), ask: words.ask } } : said;
      }
      let outcome: CardAnswerOutcome;
      try { outcome = deps.cards.answer({ approvalId, approved: decision === 'approve', surface: 'desktop', by: `desktop:${by || 'operator'}` }); }
      catch (error) { return refused(500, 'card-write-failed', error instanceof Error ? error.message : String(error), pane, 'answer'); }
      if (!outcome.accepted) {
        const settled = outcome.record ? { answeredOn: outcome.record.surface, approved: outcome.record.approved } : {};
        deps.refuse({ principal: 'nexus:agents', kind: 'http-token', pane, action: 'answer', result: 'denied', danger: 'n/a', reason: `${outcome.reason}: ${approvalId}`, at: Date.now() });
        return { status: CARD_STATUS[outcome.reason], body: { ok: false, code: outcome.reason, approvalId, ...settled } };
      }
      return { status: 200, body: { ok: true, approvalId, pane, approved: outcome.record.approved } };
    },
  };
}

let shared: ReturnType<typeof createElsAgentsRoute> | undefined;
let sharedSubagentUx: (() => SubagentUxProjection | undefined) | undefined;
/** One route object per Nexus process (lazy, nothing runs until a request arrives). */
export function elsAgentsRoute(subagentUx?: () => SubagentUxProjection | undefined): ReturnType<typeof createElsAgentsRoute> {
  if (subagentUx) sharedSubagentUx = subagentUx;
  shared ??= createElsAgentsRoute({ ...defaultElsAgentsDeps(), subagentUx: () => sharedSubagentUx?.() });
  return shared;
}
