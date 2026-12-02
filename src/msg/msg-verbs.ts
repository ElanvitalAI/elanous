// MSG-THREE-VERBS (0.4.7 P1 · RFC-ONE-RUNTIME):
// Canonical mail speech acts = 3 action verbs (`ask` · `propose` · `decide`) + `fact`.
// - `msg_messages.verb` stores the canonical verb while remaining 100% read-compatible with legacy `kind × intent`.
// - Wake eligibility: ONLY open `ask` / `propose` addressed to the target seat wake it (`fact` wakes = 0, `decide` wakes = 0).
// - Overdue open `ask` (and `propose`) escalates exactly 1 step up the seat ladder (`parentOf`).
// - Public `eln msg` top-level subcommands stay <= 10 (legacy/internal subcommands remain hidden aliases).

export const MSG_VERBS = ['ask', 'propose', 'decide', 'fact'] as const;
export type MsgVerb = typeof MSG_VERBS[number];

/** Canonical visible top-level `eln msg` subcommands (count <= 10). */
export const MSG_PUBLIC_SUBCOMMANDS = [
  'list',
  'post',
  'ack',
  'ask',
  'thread',
  'count',
  'unread',
  'watch',
  'route',
  'triage',
] as const;

export function isMsgVerb(value: unknown): value is MsgVerb {
  return typeof value === 'string' && (MSG_VERBS as readonly string[]).includes(value);
}

/** Map legacy `kind × intent` fields (or an explicit `verb`) to one of `ask | propose | decide | fact`. */
export function verbFromKindIntent(input: {
  readonly verb?: unknown;
  readonly kind?: string | null;
  readonly intent?: string | null;
}): MsgVerb {
  if (isMsgVerb(input.verb)) return input.verb;
  if (typeof input.verb === 'string') {
    const normalized = input.verb.trim().toLowerCase();
    if (isMsgVerb(normalized)) return normalized;
  }
  const kind = input.kind?.trim().toLowerCase() ?? '';
  const intent = input.intent?.trim().toLowerCase() ?? '';
  if (kind === 'propose' || kind === 'proposal') return 'propose';
  if (intent === 'decision' || kind === 'decision' || kind === 'decide') return 'decide';
  if (intent === 'request' || kind === 'request' || kind === 'question' || kind === 'ask') return 'ask';
  return 'fact';
}

/** Map a canonical verb back to the legacy 4-value `intent` column for backwards compatibility. */
export function legacyIntentFromVerb(verb: MsgVerb): 'request' | 'decision' | 'info' {
  if (verb === 'ask' || verb === 'propose') return 'request';
  if (verb === 'decide') return 'decision';
  return 'info';
}

/** Read-compatible verb accessor for any stored Message (explicit `verb` column first, else `kind × intent`). */
export function effectiveMsgVerb(msg: {
  readonly verb?: MsgVerb | null;
  readonly kind?: string | null;
  readonly intent?: string | null;
}): MsgVerb {
  return verbFromKindIntent({ verb: msg.verb ?? undefined, kind: msg.kind, intent: msg.intent });
}

/** Wake predicate (MSG-THREE-VERBS): ONLY open `ask` / `propose` addressed directly to `recipientSeat` may wake it.
 *  `fact` NEVER wakes (0 wakes); `decide` never wakes; closed/acked mail never wakes; mail to another seat never wakes. */
export function shouldWakeForVerb(input: {
  readonly verb?: MsgVerb | null;
  readonly kind?: string | null;
  readonly intent?: string | null;
  readonly to: string;
  readonly recipientSeat: string;
  readonly open: boolean;
}): boolean {
  if (!input.open) return false;
  if (input.to.trim().toUpperCase() !== input.recipientSeat.trim().toUpperCase()) return false;
  const verb = effectiveMsgVerb(input);
  return verb === 'ask' || verb === 'propose';
}

export interface EscalationCandidate {
  readonly id: number;
  readonly from: string;
  readonly to: string;
  readonly verb?: MsgVerb | null;
  readonly kind?: string | null;
  readonly intent?: string | null;
  readonly open: boolean;
  readonly deadlineAt?: string | null;
}

export interface AskEscalation {
  readonly messageId: number;
  readonly from: string;
  readonly originalTo: string;
  readonly escalatedTo: string;
  readonly verb: 'ask' | 'propose';
  readonly deadlineAt: string;
  readonly overdueMs: number;
}

/** Evaluate overdue open `ask`/`propose` messages and escalate each exactly 1 step up the ladder (`parentOf`). */
export function evaluateAskEscalations(
  messages: readonly EscalationCandidate[],
  opts: {
    readonly nowMs: number;
    readonly parentOf: (seat: string) => string | null;
  },
): {
  readonly escalations: readonly AskEscalation[];
  readonly wakeRecipients: readonly string[];
} {
  const escalations: AskEscalation[] = [];
  const wakeSet = new Set<string>();
  for (const msg of messages) {
    if (!msg.open || !msg.deadlineAt) continue;
    const verb = effectiveMsgVerb(msg);
    if (verb !== 'ask' && verb !== 'propose') continue;
    const deadlineMs = Date.parse(msg.deadlineAt);
    if (!Number.isFinite(deadlineMs) || opts.nowMs <= deadlineMs) continue;
    const parent = opts.parentOf(msg.to);
    if (!parent) continue;
    escalations.push({
      messageId: msg.id,
      from: msg.from,
      originalTo: msg.to,
      escalatedTo: parent,
      verb,
      deadlineAt: msg.deadlineAt,
      overdueMs: opts.nowMs - deadlineMs,
    });
    wakeSet.add(parent);
  }
  return {
    escalations,
    wakeRecipients: [...wakeSet],
  };
}
