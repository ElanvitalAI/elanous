// COEVO-CHAT-CARD-THREE-DOORS — the chat result card's doors and correction reach the recipe ledger here.
// POST /v1/rtcu/output-card/action { card, event } → handleOutputCard (drafts only: nothing runs, nothing is ordered).
// The card comes back from the client, so its buttons are re-derived from status and run (a client cannot enable a door).
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { effectiveInstanceRoot } from '../../instance/resolve.js';
import { OUTPUT_CARD_KIND, handleOutputCard, outputCardButtons, type OutputCard } from '../../rtcu/output-first-card.js';
import { jsonResponse } from './json-response.js';

export const OUTPUT_CARD_ACTION_PATH = '/v1/rtcu/output-card/action';
const STATUSES = new Set(['done', 'failed', 'needs-human']);
const DOORS = new Set(['recipe', 'weave', 'video']);
const str = (value: unknown): value is string => typeof value === 'string' && value.length > 0;

function cardFrom(value: unknown): OutputCard | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const card = value as Record<string, unknown>;
  const ref = card.ref as Record<string, unknown> | undefined;
  const replay = card.replay as Record<string, unknown> | undefined;
  if (card.kind !== OUTPUT_CARD_KIND || !STATUSES.has(card.status as string) || !str(card.title) || !str(card.app)) return null;
  if (!ref || !str(ref.graph) || !str(ref.run) || !str(ref.node) || !replay || typeof replay.href !== 'string') return null;
  if (!Array.isArray(card.irreversible) || !card.irreversible.every(item => typeof item === 'string')) return null;
  const status = card.status as OutputCard['status'];
  return { ...(card as unknown as OutputCard), buttons: outputCardButtons(ref.run, status) };
}

type CardEvent = Parameters<typeof handleOutputCard>[2];
function eventFrom(value: unknown): CardEvent | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const event = value as Record<string, unknown>;
  if (DOORS.has(event.door as string) && str(event.runId)) return { door: event.door as 'recipe', runId: event.runId };
  if (str(event.correction)) return { correction: event.correction };
  return null;
}

/** The ledger root: the instance's rtcu folder unless the host names one. */
export async function handleOutputCardActionPost(req: Request, root = join(effectiveInstanceRoot(), 'rtcu')): Promise<Response> {
  let body: unknown;
  try { body = await req.json(); } catch { return jsonResponse({ error: 'bad_request', reason: 'json body required' }, 400); }
  const input = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const card = cardFrom(input.card);
  const event = eventFrom(input.event);
  if (!card || !event) return jsonResponse({ error: 'bad_request', reason: 'card and event required' }, 400);
  mkdirSync(root, { recursive: true });
  const saved = handleOutputCard(root, card, event);
  return saved ? jsonResponse(saved) : jsonResponse({ error: 'refused', reason: 'door closed for this card' }, 409);
}
