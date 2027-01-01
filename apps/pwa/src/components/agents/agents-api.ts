// DESKTOP-AGENTS-ROUTE · the Agents screen's two calls (daemon: src/nexus/api/els-agents-route.ts).
// ⛔ 경로는 «잎»에서 읽는다 · 확장자를 붙이지 않는다(R-PWA3).
import { whereAsked } from '@/lib/finger-needed';
import { ELS_AGENTS_ANSWER_PATH, ELS_AGENTS_PATH, ELS_AGENTS_STOP_PATH } from '../../../../../src/nexus/api/rest-route-paths';
import type { DaemonClient } from '@/lib/daemon-client';
import type { AgentsWireView } from './agents-list-view-items';

export function fetchAgents(client: Pick<DaemonClient, 'fetchJson'>): Promise<AgentsWireView> {
  return client.fetchJson<AgentsWireView>(ELS_AGENTS_PATH);
}

/** One stop through the els control door; the mode is the one the model offered for that row (never defaulted here). */
export function stopAgent(client: Pick<DaemonClient, 'fetchJson'>, stop: { readonly pane: string; readonly mode: string }): Promise<{ ok: boolean; message?: string }> {
  return client.fetchJson(ELS_AGENTS_STOP_PATH, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ pane: stop.pane, mode: stop.mode }),
  });
}

/** One answer to the row's approval card (APPROVAL-ONE-CARD-MANY-SURFACES): the card id comes from the model, never typed. */
export function answerAgent(
  client: Pick<DaemonClient, 'fetchJson'>,
  answer: { readonly pane: string; readonly approvalId: string; readonly decision: 'approve' | 'reject' },
): Promise<{ ok: boolean; code?: string; answeredOn?: string; approved?: boolean | null }> {
  return client.fetchJson(ELS_AGENTS_ANSWER_PATH, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ pane: answer.pane, approvalId: answer.approvalId, decision: answer.decision, ...whereAsked() }),
  });
}
