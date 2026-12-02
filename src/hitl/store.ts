// APPROVAL-ONE-CARD-MANY-SURFACES (DESKTOP-APP.md §8) — one approval = one card, answerable from several surfaces, once.
// S: an eln TUI in an els pane asks a person (WAITING_APPROVAL), but only its own keyboard could answer; the desktop Agents
//    row, Telegram and the TUI each saw a different thing (or nothing), and els refuses machine input on that pane
//    (core.ts machineInputRefusal · «use an authenticated human attach key») — rightly.
// C: answering by typing into the pane would bypass that refusal; an answer store inside one process cannot be reached by
//    the Nexus (desktop) or the Telegram bot.
// Q: how do three surfaces answer the SAME approval exactly once, without touching the pane's input?
// A: the asking process opens a CARD in a per-host card directory (`<state>/hitl/cards/<id>.card.json`) carrying its pane
//    address; every surface answers the card through one verifier, and the first answer is the one file created with
//    O_EXCL (`<id>.answer.json`) — atomic across processes. The asking process watches its card and takes the answer;
//    the other surfaces see the card closed. Nothing is ever typed into the pane.
// 세 얼굴:
//   관측 — every answer and refusal is a record (answer file · refusal reason returned to the surface, which audits it).
//   판단 근거 — verifyApprovalAnswer: card id shape · card exists · not expired · surface allowed by the card · a human
//              attestation from that surface's own auth gate (Nexus operator auth · Telegram owner chat · the TUI keyboard).
//   수복과 인계 — an expired/closed card refuses late answers with a reason; the asker falls back to its own keyboard prompt.
//
// The in-memory HitlApprovalStore below is the same rule for one requestConfirmation race (confirm.ts strict door); its
// verifier is always injected by the caller — there is no default that trusts a token shape.

import { linkSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import type { HitlAnswer } from './confirm.js';

// ── File card store (cross-process) ─────────────────────────────────────────────────────────────────────────────────────

/** The surfaces that may answer a card. */
export const APPROVAL_SURFACES = ['tui', 'desktop', 'telegram'] as const;
export type ApprovalSurface = typeof APPROVAL_SURFACES[number];

export interface ApprovalCard {
  readonly approvalId: string;
  /** The els pane id the asking process runs in (ELANOUS_ELS_PANE) — the desktop Agents row joins on it. */
  readonly pane?: string;
  readonly seat?: string;
  /** One line a person reads on every surface (secrets already masked by the asker). */
  readonly title: string;
  readonly kind: 'bash' | 'graph';
  /** Surfaces allowed to answer this card. */
  readonly surfaces: readonly ApprovalSurface[];
  readonly createdAt: number;
  readonly expiresAt: number;
}

/** A surface's statement that a person answered — produced only by that surface's own auth gate. */
export interface HumanAttestation {
  readonly surface: ApprovalSurface;
  /** `<surface>:<who>` — e.g. `desktop:op-proxy`, `telegram:12345`, `tui:keyboard`. */
  readonly by: string;
}

export interface CardAnswerAttempt extends HumanAttestation {
  readonly approvalId: string;
  readonly approved: boolean;
}

export interface CardAnswerRecord {
  readonly approvalId: string;
  /** null = the card was closed by its asker without an answer (timeout · cancel). */
  readonly approved: boolean | null;
  readonly surface: ApprovalSurface | 'closed';
  readonly by: string;
  readonly at: number;
}

export type CardRefusal = 'invalid-id' | 'unknown-card' | 'expired' | 'surface-not-allowed' | 'not-human' | 'already-answered';

export type CardAnswerOutcome =
  | { readonly accepted: true; readonly record: CardAnswerRecord }
  | { readonly accepted: false; readonly reason: CardRefusal; readonly record?: CardAnswerRecord };

/** Ids are file names and Telegram callback data (64 bytes with prefix): a closed alphabet, bounded length. */
const APPROVAL_ID = /^ap-[a-f0-9]{20}$/;
export const isApprovalId = (value: unknown): value is string => typeof value === 'string' && APPROVAL_ID.test(value);
export const newApprovalId = (): string => `ap-${randomBytes(10).toString('hex')}`;

/**
 * The verifier — pure. Refuses when the id is malformed, the card is unknown, expired, not open to this surface, or the
 * attestation is not this surface's own (`by` must be `<surface>:<who>` with a non-empty who). Single-answer is the
 * store's O_EXCL create, not this function.
 */
export function verifyApprovalAnswer(card: ApprovalCard | undefined, attempt: CardAnswerAttempt, now: number): CardRefusal | null {
  if (!isApprovalId(attempt.approvalId)) return 'invalid-id';
  if (!card || card.approvalId !== attempt.approvalId) return 'unknown-card';
  if (now >= card.expiresAt) return 'expired';
  if (!card.surfaces.includes(attempt.surface)) return 'surface-not-allowed';
  const prefix = `${attempt.surface}:`;
  if (typeof attempt.by !== 'string' || !attempt.by.startsWith(prefix) || attempt.by.length <= prefix.length) return 'not-human';
  return null;
}

export interface OpenCardInput {
  readonly pane?: string;
  readonly seat?: string;
  readonly title: string;
  readonly kind: 'bash' | 'graph';
  readonly ttlMs: number;
  readonly surfaces?: readonly ApprovalSurface[];
}

export class FileApprovalCardStore {
  constructor(private readonly dir: string, private readonly now: () => number = Date.now) {}

  private cardPath(id: string): string { return join(this.dir, `${id}.card.json`); }
  private answerPath(id: string): string { return join(this.dir, `${id}.answer.json`); }

  /** Open a new card (atomic write: temp file + rename). */
  open(input: OpenCardInput): ApprovalCard {
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    this.sweep();
    const at = this.now();
    const card: ApprovalCard = {
      approvalId: newApprovalId(),
      ...(input.pane ? { pane: input.pane } : {}),
      ...(input.seat ? { seat: input.seat } : {}),
      title: input.title.slice(0, 300),
      kind: input.kind,
      surfaces: input.surfaces ?? APPROVAL_SURFACES,
      createdAt: at,
      expiresAt: at + Math.max(1, input.ttlMs),
    };
    const tmp = `${this.cardPath(card.approvalId)}.tmp`;
    writeFileSync(tmp, JSON.stringify(card), { mode: 0o600 });
    renameSync(tmp, this.cardPath(card.approvalId));
    return card;
  }

  card(id: string): ApprovalCard | undefined {
    if (!isApprovalId(id)) return undefined;
    try { return JSON.parse(readFileSync(this.cardPath(id), 'utf8')) as ApprovalCard; } catch { return undefined; }
  }

  answerOf(id: string): CardAnswerRecord | undefined {
    if (!isApprovalId(id)) return undefined;
    try { return JSON.parse(readFileSync(this.answerPath(id), 'utf8')) as CardAnswerRecord; } catch { return undefined; }
  }

  /** The single answer door: verifier first, then the one O_EXCL create — the first answer wins, any later one is refused. */
  answer(attempt: CardAnswerAttempt): CardAnswerOutcome {
    const card = this.card(attempt.approvalId);
    const refusal = verifyApprovalAnswer(card, attempt, this.now());
    if (refusal === 'expired' || refusal === 'surface-not-allowed' || refusal === 'not-human') {
      const settled = this.answerOf(attempt.approvalId);
      if (settled) return { accepted: false, reason: 'already-answered', record: settled };
    }
    if (refusal) return { accepted: false, reason: refusal };
    const record: CardAnswerRecord = { approvalId: attempt.approvalId, approved: attempt.approved, surface: attempt.surface, by: attempt.by, at: this.now() };
    return this.settle(record);
  }

  /** The asker closes its card without an answer (its prompt timed out or was cancelled): later answers are refused. */
  close(id: string, by: string): CardAnswerOutcome {
    if (!isApprovalId(id)) return { accepted: false, reason: 'invalid-id' };
    return this.settle({ approvalId: id, approved: null, surface: 'closed', by, at: this.now() });
  }

  /** The complete record is written to a private temp file first, then hard-linked to the answer path: link(2) fails with
   *  EEXIST when an answer exists, so the first answer is published whole (never an empty file a reader could see). */
  private settle(record: CardAnswerRecord): CardAnswerOutcome {
    const target = this.answerPath(record.approvalId);
    const tmp = `${target}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
    writeFileSync(tmp, JSON.stringify(record), { mode: 0o600 });
    try { linkSync(tmp, target); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
        const settled = this.answerOf(record.approvalId);
        return { accepted: false, reason: 'already-answered', ...(settled ? { record: settled } : {}) };
      }
      throw error;
    }
    finally { rmSync(tmp, { force: true }); }
    return { accepted: true, record };
  }

  /** Open cards (not answered, not closed, not expired), keyed by pane — the desktop Agents row join. */
  openByPane(): Map<string, ApprovalCard> {
    const out = new Map<string, ApprovalCard>();
    let names: string[];
    try { names = readdirSync(this.dir); } catch { return out; }
    const at = this.now();
    for (const name of names) {
      if (!name.endsWith('.card.json')) continue;
      const id = name.slice(0, -'.card.json'.length);
      const card = this.card(id);
      if (!card?.pane || at >= card.expiresAt || this.answerOf(id)) continue;
      const prior = out.get(card.pane);
      if (!prior || prior.createdAt < card.createdAt) out.set(card.pane, card);
    }
    return out;
  }

  private sweep(): void {
    let names: string[];
    try { names = readdirSync(this.dir); } catch { return; }
    // Cards an hour past expiry are swept on the next open (one directory read, no resident).
    // 출처: one hour after expiry keeps a just-decided card readable for every surface's refresh, then the file goes.
    const cutoff = this.now() - 3_600_000;
    for (const name of names) {
      if (!name.endsWith('.card.json')) continue;
      const id = name.slice(0, -'.card.json'.length);
      const card = this.card(id);
      const stale = card ? card.expiresAt < cutoff : (() => { try { return statSync(join(this.dir, name)).mtimeMs < cutoff; } catch { return false; } })();
      if (!stale) continue;
      rmSync(this.cardPath(id), { force: true });
      rmSync(this.answerPath(id), { force: true });
    }
  }
}

/** `<state>/hitl/cards` — the TUI that asks and the Nexus that answers on one host read the same directory. */
export function approvalCardDir(stateRoot: string): string {
  return join(stateRoot, 'hitl', 'cards');
}

// ── In-memory door for one requestConfirmation race (confirm.ts strict mode) ───────────────────────────────────────────

export type AuthVerifyFn = (token: string) => boolean;

export interface AnswerAttempt {
  /** The approval id the answer is for. */
  approvalId: string;
  /** The answer itself. */
  answer: HitlAnswer;
  /** The surface that delivered it ('tui' | 'web' | 'telegram' | string). */
  surface: string;
  /** Human authentication token accompanying the answer. */
  token: string;
}

export interface AnswerOutcome {
  /** Whether the attempt became THE answer for the approval id. */
  accepted: boolean;
  /** The winning answer, when accepted. */
  answer?: HitlAnswer;
  /** The surface that won, when accepted. */
  surface?: string;
  /** Refusal reason for a rejected attempt. */
  reason?: 'invalid-token' | 'already-answered';
}

/** First verified answer for an id wins; the second is refused. The verifier is the caller's (no default trusts a token). */
export class HitlApprovalStore {
  #decided = new Map<string, { answer: HitlAnswer; surface: string }>();
  constructor(private readonly authFn: AuthVerifyFn) {}

  answerRequest(attempt: AnswerAttempt): AnswerOutcome {
    if (!attempt.token || !this.authFn(attempt.token)) return { accepted: false, reason: 'invalid-token' };
    if (this.#decided.has(attempt.approvalId)) return { accepted: false, reason: 'already-answered' };
    const won = { answer: attempt.answer, surface: attempt.surface };
    this.#decided.set(attempt.approvalId, won);
    return { accepted: true, answer: won.answer, surface: won.surface };
  }

  /** Read back the settled answer for an id (tests/dashboards). */
  settled(approvalId: string): { answer: HitlAnswer; surface: string } | undefined {
    return this.#decided.get(approvalId);
  }
}
