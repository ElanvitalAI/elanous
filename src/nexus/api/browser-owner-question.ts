// BROWSER-SITE-QUESTION-ON-THE-PHONE — the desktop app asks «open another site?» on the computer; this door puts the same question on the
// owner's phone as one decision card (the ledger and the card service that already exist) and says whether the owner pressed.
// The asker never answers: only a person's press that the ledger recorded on a card counts, for this card, before its time is over.
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { debug } from '../../debug/log.js';
import { CARD_PLAIN_REF } from '../../decisions/decision-cards.js';
import { DecisionLedger, type DecisionEntry } from '../../decisions/decision-ledger.js';
import { OWNER_QUESTION_CARD_AGENT, OWNER_QUESTION_EXPIRED, OWNER_QUESTION_PATH, ownerQuestionText, parseOwnerQuestion, type OwnerAnswer } from '../../browser-shared/owner-question.js';
import policyPack from '../../../graphs/policies/desktop-browser-policy.js';
import { jsonResponse } from './json-response.js';

const PRESSED_ON = new Set(['telegram', 'discord', 'slack', 'webpush', 'pwa']);

export interface OwnerQuestionDeps {
  authorize: (request: Request) => boolean;
  ledger?: DecisionLedger;
  now?: () => number;
  /** Send new cards now instead of at the next tick. */
  hurry?: () => void;
}

function limits(): { waitMs: number; maxOpen: number } {
  const c = (policyPack as { credentials?: { phone_consent_wait_ms?: unknown; phone_questions_open_max?: unknown } }).credentials;
  if (typeof c?.phone_consent_wait_ms !== 'number' || typeof c.phone_questions_open_max !== 'number') throw new Error('desktop-browser policy: credentials.phone_consent_wait_ms / phone_questions_open_max missing');
  return { waitMs: c.phone_consent_wait_ms, maxOpen: c.phone_questions_open_max };
}

/** Each platform keeps which card it sent in its own file, maybe from another process: a card with a message is really on a phone. */
function reached(ledger: DecisionLedger, id: string): boolean {
  const dir = dirname(ledger.path);
  let files: string[];
  try { files = readdirSync(dir).filter(name => /^cards-[a-z]+\.json$/u.test(name)); } catch { return false; }
  return files.some((name) => {
    try { return ((JSON.parse(readFileSync(join(dir, name), 'utf8')) as { cards?: Record<string, { refs?: unknown[] }> }).cards?.[id]?.refs?.length ?? 0) > 0; } catch { return false; }
  });
}

export function ownerAnswer(entry: DecisionEntry, sent: boolean): OwnerAnswer {
  if (entry.status === 'open') return { answer: 'wait', sent };
  const by = entry.decidedBy;
  const inTime = !!entry.dueAt && !!entry.decidedAt && Date.parse(entry.decidedAt) < Date.parse(entry.dueAt);
  const allowed = entry.status === 'decided' && entry.choice !== undefined && entry.choice !== 'z' && by?.kind === 'human' && PRESSED_ON.has(by.via ?? '') && inTime;
  const selected = allowed ? entry.options.find((option) => option.key === entry.choice)?.consequence : undefined;
  return { answer: selected ?? (allowed ? 'allow' : 'deny'), sent };
}

export async function handleOwnerQuestion(req: Request, deps: OwnerQuestionDeps): Promise<Response> {
  if (!deps.authorize(req)) return jsonResponse({ error: 'unauthorized' }, 401);
  const pathname = new URL(req.url).pathname;
  const ledger = deps.ledger ?? new DecisionLedger();
  const now = deps.now?.() ?? Date.now();
  if (pathname === OWNER_QUESTION_PATH) {
    if (req.method !== 'POST') return jsonResponse({ error: 'method-not-allowed' }, 405);
    const question = parseOwnerQuestion(await req.json().catch(() => null));
    if (!question) return jsonResponse({ error: 'bad_request' }, 400);
    const { waitMs, maxOpen } = limits();
    const waiting = ledger.list({ status: 'open' }).filter(e => e.raisedBy.agent === OWNER_QUESTION_CARD_AGENT && Date.parse(e.dueAt ?? '') > now);
    if (waiting.length >= maxOpen) {
      debug.log('browser.owner-question', 'refused', { reason: 'too-many-open', open: waiting.length });
      return jsonResponse({ error: 'too-many-open' }, 429);
    }
    const text = ownerQuestionText(question);
    const options = question.choices?.length
      ? [...question.choices.map((choice, index) => ({ key: String.fromCharCode(97 + index), label: choice.label, consequence: choice.id })), { key: 'z', label: text.no, consequence: 'deny', refuses: true as const }]
      : [{ key: 'a', label: text.open, consequence: 'allow' }, ...(question.allowAlways === false ? [] : [{ key: 'c', label: text.always, consequence: 'allow-always' }]), { key: 'b', label: text.no, consequence: 'deny', refuses: true as const }];
    const card = ledger.raise({
      title: text.title, category: 'other', raisedBy: { agent: OWNER_QUESTION_CARD_AGENT },
      scqa: { s: text.detail, c: text.note },
      options,
      recommendation: { skipped: true, reason: 'Only the owner can allow another site.' },
      refs: [CARD_PLAIN_REF], dueAt: new Date(now + waitMs).toISOString(),
    });
    debug.log('browser.owner-question', 'raised', { card: card.id, host: question.host });
    deps.hurry?.();
    return jsonResponse({ id: card.id }, 201);
  }
  const id = /^D-\d{8}-\d+$/u.exec(pathname.slice(OWNER_QUESTION_PATH.length + 1))?.[0];
  let entry: DecisionEntry | null = null;
  try { entry = id ? ledger.show(id) : null; } catch { /* no such card */ }
  // Only the cards of this door: the state of any other decision is not told here.
  if (!entry || entry.raisedBy.agent !== OWNER_QUESTION_CARD_AGENT) return jsonResponse({ error: 'not-found' }, 404);
  if (req.method === 'GET' && entry.status === 'open' && (!entry.dueAt || !Number.isFinite(Date.parse(entry.dueAt)) || Date.parse(entry.dueAt) <= now)) {
    try { entry = ledger.withdraw(entry.id, OWNER_QUESTION_EXPIRED); } catch { entry = ledger.show(entry.id); }
    deps.hurry?.();
  }
  if (req.method === 'GET') return jsonResponse(ownerAnswer(entry, reached(ledger, entry.id)));
  if (req.method !== 'DELETE') return jsonResponse({ error: 'method-not-allowed' }, 405);
  if (entry.status === 'open') {
    try { ledger.withdraw(entry.id, 'Answered on the computer, or no longer needed.'); } catch { /* pressed in the same moment: the answer stays in the ledger */ }
    debug.log('browser.owner-question', 'closed', { card: entry.id });
    deps.hurry?.();
  }
  return jsonResponse({ ok: true });
}
