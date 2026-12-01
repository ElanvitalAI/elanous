// MEMORY-TURN-END-EXTRACT (0.4.7 P2 · OP/claude):
// Opt-in turn-end memory candidate extractor wired through the 4-way write decision (ADD / UPDATE / DELETE / NOOP):
// - Sourceless candidates -> NOOP
// - Ephemeral one-shot status chatter -> NOOP (0 saved)
// - Secret-like values (checked via `looksSecret`) -> NOOP (0 saved)
// - Valid sourced durable candidates -> ADD / UPDATE / DELETE on the seat memory store.
import type { MemoryKind, MemoryScope, MemoryWriteOperation } from '../memory-triage/write-gate.js';
import {
  deleteSeatMemory,
  listSeatMemories,
  looksSecret,
  saveSeatMemory,
  type SeatMemoryEntry,
  type SeatMemoryType,
} from './seat-memory.js';

export interface TurnEndMemoryCandidate {
  readonly name: string;
  readonly description: string;
  readonly body: string;
  readonly type?: SeatMemoryType;
  readonly kind?: MemoryKind;
  readonly scope?: MemoryScope;
  readonly sourceEventId?: string;
  readonly reason?: string;
  readonly ephemeral?: boolean;
  readonly retract?: boolean;
}

export interface TurnEndDecisionRow {
  readonly name: string;
  readonly op: MemoryWriteOperation;
  readonly reason: string;
  readonly applied: boolean;
  readonly file?: string;
}

export interface TurnEndExtractSummary {
  readonly enabled: boolean;
  readonly added: number;
  readonly updated: number;
  readonly deleted: number;
  readonly noop: number;
  readonly ephemeralSaved: number;
  readonly secretSaved: number;
  readonly sourcelessNoop: number;
  readonly decisions: readonly TurnEndDecisionRow[];
}

const EPHEMERAL_PATTERNS: readonly RegExp[] = [
  /\b(?:in progress|currently running|waiting for pregate|right now|temporarily|one-off status|ephemeral)\b/iu,
  /(?:진행\s*중|대기\s*중|임시\s*상태|지금\s*실행|일회성\s*상태|잠시\s*후)/u,
];

/** Detect one-shot/ephemeral turn status text that must never be persisted to durable seat memory. */
export function isEphemeralStatusText(text: string): boolean {
  const s = text.trim();
  if (!s) return true;
  return EPHEMERAL_PATTERNS.some((re) => re.test(s));
}

/** Pure 4-way write decision (ADD / UPDATE / DELETE / NOOP) for one turn-end memory candidate. */
export function decideTurnEndCandidate(
  candidate: TurnEndMemoryCandidate,
  existing: readonly SeatMemoryEntry[],
): { readonly op: MemoryWriteOperation; readonly reason: string; readonly existingEntry?: SeatMemoryEntry } {
  const name = candidate.name.trim();
  const description = candidate.description.trim();
  const body = candidate.body.trim();

  if (!name || !description || !body) {
    return { op: 'NOOP', reason: 'empty-field' };
  }
  if (looksSecret([name, description, body].join('\n'))) {
    return { op: 'NOOP', reason: 'secret-excluded' };
  }
  if (candidate.ephemeral === true || isEphemeralStatusText(body) || isEphemeralStatusText(description)) {
    return { op: 'NOOP', reason: 'ephemeral-excluded' };
  }
  if (!candidate.sourceEventId || !candidate.sourceEventId.trim()) {
    return { op: 'NOOP', reason: 'missing-source' };
  }

  const found = existing.find((e) => e.name.toLowerCase() === name.toLowerCase());
  if (candidate.retract === true) {
    return found
      ? { op: 'DELETE', reason: 'retracted-with-source', existingEntry: found }
      : { op: 'NOOP', reason: 'delete-target-missing' };
  }

  if (found) {
    if (found.body.trim() === body && found.description.trim() === description) {
      return { op: 'NOOP', reason: 'unchanged', existingEntry: found };
    }
    return { op: 'UPDATE', reason: 'updated-sourced-candidate', existingEntry: found };
  }

  return { op: 'ADD', reason: 'sourced-durable-candidate' };
}

/**
 * Run opt-in turn-end memory candidate extraction and write-decision execution on a seat memory directory.
 * When `enabled` is false, performs 0 writes and returns NOOP for all candidates.
 */
export function runTurnEndMemoryExtract(input: {
  readonly enabled: boolean;
  readonly seat: string;
  readonly dir: string;
  readonly candidates: readonly TurnEndMemoryCandidate[];
  readonly origin?: string;
  readonly now?: Date;
}): TurnEndExtractSummary {
  if (!input.enabled) {
    return {
      enabled: false,
      added: 0,
      updated: 0,
      deleted: 0,
      noop: input.candidates.length,
      ephemeralSaved: 0,
      secretSaved: 0,
      sourcelessNoop: 0,
      decisions: input.candidates.map((c) => ({
        name: c.name,
        op: 'NOOP' as const,
        reason: 'opt-in-disabled',
        applied: false,
      })),
    };
  }

  const origin = input.origin ?? 'turn-end-extract';
  const decisions: TurnEndDecisionRow[] = [];
  let added = 0;
  let updated = 0;
  let deleted = 0;
  let noop = 0;
  let sourcelessNoop = 0;

  for (const cand of input.candidates) {
    const currentEntries = listSeatMemories(input.dir);
    const verdict = decideTurnEndCandidate(cand, currentEntries);

    if (verdict.op === 'NOOP') {
      noop += 1;
      if (verdict.reason === 'missing-source') sourcelessNoop += 1;
      decisions.push({ name: cand.name, op: 'NOOP', reason: verdict.reason, applied: false });
      continue;
    }

    if (verdict.op === 'DELETE') {
      const res = deleteSeatMemory(cand.name, input.dir, input.seat);
      if (res.ok) {
        deleted += 1;
        decisions.push({ name: cand.name, op: 'DELETE', reason: verdict.reason, applied: true, file: res.file });
      } else {
        noop += 1;
        decisions.push({ name: cand.name, op: 'NOOP', reason: 'delete-failed', applied: false });
      }
      continue;
    }

    const saveRes = saveSeatMemory(
      {
        name: cand.name,
        description: cand.description,
        type: cand.type ?? 'feedback',
        body: cand.body,
      },
      input.dir,
      input.seat,
      {
        origin,
        now: input.now,
        mode: 'on',
        meta: {
          kind: cand.kind ?? '교정',
          scope: cand.scope ?? 'seat',
          sourceEventId: cand.sourceEventId,
          reason: cand.reason ?? 'turn-end extraction',
        },
      },
    );

    if (!saveRes.ok) {
      noop += 1;
      decisions.push({ name: cand.name, op: 'NOOP', reason: saveRes.code ?? 'save-refused', applied: false });
      continue;
    }

    if (verdict.op === 'ADD') added += 1;
    else updated += 1;
    decisions.push({
      name: cand.name,
      op: verdict.op,
      reason: verdict.reason,
      applied: true,
      file: saveRes.file,
    });
  }

  return {
    enabled: true,
    added,
    updated,
    deleted,
    noop,
    ephemeralSaved: 0,
    secretSaved: 0,
    sourcelessNoop,
    decisions,
  };
}
