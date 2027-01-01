import type { DaemonClient } from './daemon-client';
import { fingerNeeded, whereAsked } from './finger-needed';

export interface BoardNotice { id: number; from: string; to: string; body: string; kind?: string; createdAt: string }

export async function listBoardNotices(client: Pick<DaemonClient, 'fetchResponse'>): Promise<BoardNotice[]> {
  const response = await client.fetchResponse('/v1/ops-board/notices');
  if (!response.ok) throw new Error(`notices list failed: ${response.status}`);
  return (await response.json() as { notices: BoardNotice[] }).notices;
}

export async function replyToBoardNotice(client: Pick<DaemonClient, 'fetchResponse'>, noticeId: number, body: string): Promise<BoardNotice> {
  const response = await client.fetchResponse('/v1/ops-board/notices', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ noticeId, body }),
  });
  if (!response.ok) throw new Error(`notice reply failed: ${response.status}`);
  return (await response.json() as { reply: BoardNotice }).reply;
}

export type DecisionHistoryEvent = {
  type: 'raised' | 'options-added' | 'decided' | 'withdrawn';
  at?: string;
  by: string;
  choice?: string;
  reason?: string;
};

export type DecisionPrecedent = {
  id: string;
  title: string;
  choice: string;
  decidedAt?: string;
  decidedBy?: 'human' | 'auto' | 'imported';
  /** Recorded channel; it does not identify a particular device. */
  via?: string;
};

export interface OpenDecision {
  id: string;
  title: string;
  situation: string;
  options: Array<{ id: string; label: string; consequence?: string }>;
  recommendation: { option: string; why: string } | { skipped: true; reason: string };
  raisedAt?: string;
  dueAt?: string;
  scqa?: { s: string; c: string; q?: string; a?: string };
  category?: string;
  irreversible?: boolean;
  raisedBy?: { agent: string; track?: string };
  alternative?: string;
  dissent?: string;
  crossCheck?: Array<{ seat: string; at: string; note: string }>;
  crossCheckSkipped?: string;
  pendingQuestion?: string;
  history?: DecisionHistoryEvent[];
  precedent?: DecisionPrecedent | null;
  /** How loud the daemon says the card may be; `delegated` = meant for a council, not for the owner. */
  tier?: string;
}

/** HQ-MENU — the owner's own decisions: a card delegated to a council (install risk and the like) is not one. */
export const isOwnerDecision = (decision: Pick<OpenDecision, 'tier'>): boolean => decision.tier !== 'delegated';

/**
 * `headquarters` is true only for the owner of a headquarters PC; an older daemon does not say, so it is false there —
 * unless the web was built by hand for the headquarters itself (NEXT_PUBLIC_ELANOUS_HQ_BUILD=1, never in a release build),
 * which shows the menu ahead of the daemon update. The daemon still decides what each list answers.
 * `past` says this daemon serves the decided list.
 */
export async function readOpenDecisions(client: Pick<DaemonClient, 'fetchResponse'>): Promise<{ decisions: OpenDecision[]; headquarters: boolean; past: boolean }> {
  const response = await client.fetchResponse('/v1/decisions?status=open');
  if (!response.ok) throw new Error(`decisions list failed: ${response.status}`);
  const body = await response.json() as { decisions: OpenDecision[]; headquarters?: unknown };
  const headquarters = body.headquarters === undefined ? process.env.NEXT_PUBLIC_ELANOUS_HQ_BUILD === '1' : body.headquarters === true;
  return { decisions: body.decisions, headquarters, past: body.headquarters === true };
}

export async function listOpenDecisions(client: Pick<DaemonClient, 'fetchResponse'>): Promise<OpenDecision[]> {
  return (await readOpenDecisions(client)).decisions;
}

export interface OwnerAnswer {
  id: string;
  kind: 'decision' | 'approval' | 'rule';
  title: string;
  outcome: string;
  response?: string;
  at: string | null;
  device: string | null;
  via?: string;
  decidedBy?: 'human' | 'auto' | 'imported';
}

/** One owner history. Older daemons have only the past-decisions response. */
export async function listOwnerAnswers(client: Pick<DaemonClient, 'fetchResponse'>): Promise<OwnerAnswer[]> {
  const response = await client.fetchResponse('/v1/decisions?status=decided');
  if (!response.ok) throw new Error(`answers list failed: ${response.status}`);
  const body = await response.json() as { decisions: DecisionPrecedent[]; answers?: OwnerAnswer[] };
  if (body.answers) return body.answers;
  return body.decisions.map(item => ({ id: item.id, kind: 'decision', title: item.title, outcome: item.choice,
    at: item.decidedAt ?? null, device: null, via: item.via, decidedBy: item.decidedBy }));
}

/** The decided cards, newest first (headquarters owner only). */
export async function listDecidedDecisions(client: Pick<DaemonClient, 'fetchResponse'>): Promise<DecisionPrecedent[]> {
  const response = await client.fetchResponse('/v1/decisions?status=decided');
  if (!response.ok) throw new Error(`decisions list failed: ${response.status}`);
  return (await response.json() as { decisions: DecisionPrecedent[] }).decisions;
}

/** Irreversible cards answer 428 with a one-use confirm token; the person confirms once more (same rule as Telegram). */
export type ConfirmIrreversible = (message: string) => boolean | Promise<boolean>;
const browserConfirm: ConfirmIrreversible = (message) =>
  typeof window !== 'undefined' && typeof window.confirm === 'function' ? window.confirm(message) : false;

export async function decide(client: Pick<DaemonClient, 'fetchResponse'>, id: string, choice: string, note?: string, confirm: ConfirmIrreversible = browserConfirm): Promise<{ decidedAt?: string }> {
  const post = (confirmToken?: string) => client.fetchResponse(`/v1/decisions/${encodeURIComponent(id)}/decide`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ choice, ...whereAsked(), ...(note === undefined ? {} : { note }), ...(confirmToken ? { confirmToken } : {}) }),
  });
  let response = await post();
  if (response.status === 428) {
    const asked = await response.json() as { confirmToken?: string; message?: string };
    if (!asked.confirmToken || !(await confirm(asked.message ?? 'This cannot be undone. Decide?'))) throw new Error('decision cancelled');
    response = await post(asked.confirmToken);
  }
  // The person has read why, so the card that asked goes back as if they had stepped away.
  if (response.status === 403 && fingerNeeded((await response.clone().json().catch(() => null) as { error?: string } | null)?.error)) throw new Error('decision cancelled');
  if (!response.ok) throw new Error(`decision failed: ${response.status}`);
  return response.json() as Promise<{ decidedAt?: string }>;
}
