// DESKTOP-WORK-CANVAS — elanous/organ-event@1 (the swarm demo contract · elan-swarm-visual plan.html §2). One line =
// { v:1, seq, at, organ, gen, type, say?, chapter? } ⊕ the fields of its type. This file only shapes and checks a line;
// the store gives the seq, the board and the shelf read the fields they know and ignore the rest (forward compatible).

export const ORGAN_EVENT_TYPES = [
  'goal.received', 'organ.formed', 'member.joined', 'captain.elected', 'assign',
  'node.started', 'node.progress', 'node.done', 'node.failed',
  'signal.sent', 'handoff', 'artifact.produced', 'human.needed', 'human.replied',
  'aggregate', 'consistency-check', 'conflict-resolved', 'shared', 'organ.dissolved', 'memory.saved', 'verify',
] as const;
export type OrganEventType = (typeof ORGAN_EVENT_TYPES)[number];

export interface OrganArtifactRef {
  readonly id: string;
  readonly kind?: string;
  readonly title?: string;
  readonly sub?: string;
  readonly version?: number;
  readonly thumb?: string;
  readonly url?: string;
  /** The artifact id this one revises (v1 → v2). */
  readonly supersedes?: string;
}

export interface OrganDept { readonly label?: string; readonly color?: string; readonly elan?: string; readonly captain?: boolean }
export interface OrganNodeDecl { readonly id: string; readonly label?: string; readonly dept?: string; readonly deps?: readonly string[]; readonly tool?: string; readonly nodeKind?: string }

export interface OrganEvent {
  readonly v: 1;
  readonly seq: number;
  readonly at: string;
  readonly organ: string;
  readonly gen: number;
  readonly type: string;
  readonly say?: string;
  readonly node?: string;
  readonly dept?: string;
  readonly note?: string;
  readonly nodeKind?: string;
  readonly artifact?: OrganArtifactRef | string;
  readonly [key: string]: unknown;
}

export const ORGAN_ID = /^[a-z0-9][a-z0-9._-]{0,79}$/;

/** Shape one incoming line for the store: the store's seq and organ win; a missing gen is 1; a missing at is now. */
export function normalizeOrganEvent(raw: unknown, organ: string, seq: number, now: Date): { event: OrganEvent } | { error: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { error: 'an event must be an object' };
  const r = raw as Record<string, unknown>;
  const type = r.type ?? r.kind;
  if (typeof type !== 'string' || !/^[a-z][a-z0-9.-]{0,63}$/.test(type)) return { error: 'type must be a dotted word' };
  const at = typeof r.at === 'string' && Number.isFinite(Date.parse(r.at)) ? r.at : now.toISOString();
  const gen = typeof r.gen === 'number' && Number.isSafeInteger(r.gen) && r.gen > 0 ? r.gen : 1;
  // `kind` is the type's old name only when there is no `type`; next to a type it is the line's own field (signal.sent kind
  // steer · stop · door-refused — ELAN-STAGE-LIVE-RUN: the store dropped it and the stage lost what the signal was)
  const { kind: _kind, ...without } = r;
  const rest = r.type !== undefined ? r : without;
  return { event: { ...rest, ...askFields(type, r), v: 1, seq, at, organ, gen, type: type === 'human.answered' ? 'human.replied' : type } as OrganEvent };
}

// The organ kit (src/kit/elan-organ/live.ts) raises its own ledger decision and writes it as `decision`, and writes the
// answer as `human.answered` { decision, choice, by }. The board, the stage and the ask sync speak `human.replied`
// { decisionId, who, text } — read the kit's words as those, or an answered ask stays on «Needs you» forever.
function askFields(type: string, r: Record<string, unknown>): Record<string, unknown> {
  const decision = typeof r.decision === 'string' && r.decision ? r.decision : null;
  if (type === 'human.needed') return decision && typeof r.decisionId !== 'string' ? { decisionId: decision } : {};
  if (type !== 'human.answered') return {};
  return {
    ...(decision && typeof r.decisionId !== 'string' ? { decisionId: decision } : {}),
    ...(typeof r.who !== 'string' && typeof r.by === 'string' ? { who: r.by } : {}),
    ...(typeof r.text !== 'string' && typeof r.choice === 'string' ? { text: r.choice } : {}),
  };
}

export const artifactRef = (value: unknown): OrganArtifactRef | null => {
  if (typeof value === 'string' && value) return { id: value };
  if (value && typeof value === 'object' && typeof (value as { id?: unknown }).id === 'string' && (value as { id: string }).id) return value as OrganArtifactRef;
  return null;
};
