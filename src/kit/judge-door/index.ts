// kit/judge-door — JUDGE-REJECT-TO-DOOR-GUARD (REPLACE-BY-GUARD · BOARD-TRIAGE-1129 §11): the judge butler's refusals move to a
// door in front of the judgment.
//
// S: 11-30 live ledger — 6,472 «sign-refused» cases of 10,556; nearly all the SAME cell refused for the SAME reason every tick
//    (sim / E4 receipt missing · scene regression · no evidence command). Each tick re-judged the cell, re-ran the checks and
//    wrote another case — the refusals were noise, and the real work (the owner producing the receipt) was asked for once.
// C: a refusal is a fact about the cell's INPUTS (its evidence · criterion · PR facts · the judging rules version). Until one of them
//    changes, judging again can only refuse again.
// Q: where does a cell that cannot be signed stop, and when may it come back?
// A: the door. The first refusal of a reason records a door block {reason · input fingerprint · at}; while the fingerprint is
//    unchanged and the hold (agent.yaml policies.door_hold_min · JUDGE-DOOR-BLOCK-REPEAT) has not passed, the cell is held at the
//    door — no judgment, no new case. A new receipt / evidence line / PR head / rules version = a new fingerprint = the door opens
//    at once (the butler's install commit is not an input — JUDGE-DOOR-BLOCK-REPEAT).
//
// 세 얼굴: 관측 = one `door-block` case per (cell · reason · fingerprint) ⊕ TickReport.doorHeld / 판단 근거 = the reason class
//          below (structured from the refusal text) ⊕ the input fingerprint / 수복과 인계 = the refusal's existing request to the
//          owner (sim-request · must-return) is still sent once · a transient refusal (cap · mid-judgment change · write fault)
//          never closes the door.
import { createHash } from 'node:crypto';

/** Why the door is closed: no receipt (sim / E4 / pregate) · a condition not met (regression · must unmet · re-judge missing) ·
 *  an empty request (nothing to judge on). */
export type DoorReason = 'no-receipt' | 'unmet' | 'empty';
export const DOOR_REASONS: readonly DoorReason[] = ['no-receipt', 'unmet', 'empty'];

export interface DoorBlock { readonly reason: DoorReason; readonly fp: string; readonly at: string; readonly why: string }

/** Class a refusal text (the caller has already decided it is not transient — a cap wait · a mid-judgment change · a write
 *  fault never reach here). Receipt words win over «미충족»: «시뮬 영수 미충족 — 장면 X 영수 없음» is a missing receipt. */
export function doorReasonOf(why: string): DoorReason {
  const w = why.trim();
  if (!w || /근거 없음|빈 요청|no evidence rows/iu.test(w)) return 'empty';
  if (/영수 없음|receipt missing|no receipt|증거 명령 없음|no PR in evidence|no merged PR/iu.test(w)) return 'no-receipt';
  return 'unmet';
}

/** JUDGE-DOOR-BLOCK-REPEAT (0.4.18 P0 · 12-17 live: 605 door blocks / 6h on 77 cells · WIN-NATIVE-EDGES-1215 blocked 14× under 11
 *  different fingerprints): the fingerprint is the JUDGMENT's inputs only — never the butler's own install commit (a rail update
 *  re-opened every door · 392 of 629 re-blocks changed nothing but `build`) and never the shape of a fact read (`carried` = «read
 *  on an earlier pass» flips between ticks with the same content). The evidence is its set of lines: re-writing / re-ordering the
 *  same lines is no new input · a new line (receipt · PR reference) is. `rules` = the judging rules version (RULES_VERSION) —
 *  a rules change re-opens the door; a code roll-out under the same rules does not (the hold ceiling still re-judges). */
export function evidenceFacts(evidence: string | null | undefined): string[] {
  return [...new Set((evidence ?? '').split(/\r?\n/u).map(l => l.trim()).filter(Boolean))].sort();
}

/** A PR fact as judged: read-bookkeeping keys (`carried`) dropped. */
export function judgedFact(fact: unknown): unknown {
  if (!fact || typeof fact !== 'object' || Array.isArray(fact)) return fact;
  const { carried: _carried, ...rest } = fact as Record<string, unknown>;
  return rest;
}

/** The inputs a refusal depends on. Any change (a new evidence line · receipt · PR head · criterion · rules) = a new door. */
export function doorFingerprint(input: { readonly status: string; readonly title?: string | null; readonly evidence?: string | null; readonly doneCriterion?: string | null;
  readonly contract?: unknown; readonly facts: Iterable<readonly [number, unknown]>; readonly rules?: string | null }): string {
  const facts = [...input.facts].sort((a, b) => a[0] - b[0]).map(([pr, f]) => [pr, judgedFact(f)] as const);
  return createHash('sha256').update(JSON.stringify([input.status, input.title ?? '', evidenceFacts(input.evidence), input.doneCriterion ?? '', facts, input.rules ?? '', ...(input.contract ? [input.contract] : [])])).digest('hex').slice(0, 16);
}

/** Does this block still hold the cell? Same fingerprint and younger than `holdMs` (0 = the door is off). */
export function doorHolds(block: DoorBlock | undefined, fp: string, nowMs: number, holdMs: number): block is DoorBlock {
  if (!block || holdMs <= 0 || block.fp !== fp) return false;
  const at = Date.parse(block.at);
  return Number.isFinite(at) && nowMs - at < holdMs;
}

/** Drop blocks of cells no longer judged (signed · gone · left yellow) and blocks older than the hold. Pure. */
export function pruneDoor(door: Readonly<Record<string, DoorBlock>>, yellow: ReadonlySet<string>, nowMs: number, holdMs: number): Record<string, DoorBlock> {
  const out: Record<string, DoorBlock> = {};
  for (const [cell, b] of Object.entries(door)) if (yellow.has(cell) && nowMs - Date.parse(b.at) < Math.max(holdMs, 1)) out[cell] = b;
  return out;
}

export {
  checkDoorBeforeFresh,
  resolveFactsWithDoorPrecheck,
  viewFactsForCell,
  type DoorBeforeFreshInput,
  type DoorBeforeFreshResult,
  type DoorCellSnapshot,
} from './before-fresh.js';
