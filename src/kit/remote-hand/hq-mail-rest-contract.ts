// REMOTE-SEAT-MAIL-HQ-REST — wrapper-bound mail operations. The seat comes from the HQ wrapper.
import type { QueueResetDone, QueueResetSignal } from '../../msg/seat-queue-reset.js';
import type { SeatSpacesDigest } from '../../op-context-bus/seat-turn.js';
import type { HandRaiseQuery } from '../../tui/hand-raise-reply-gate.js';

export const HQ_MAIL_REST = 'seat-mail-rest';

export type GateQuery = Pick<HandRaiseQuery, 'msgId' | 'sender' | 'correlationId'>;
export type ResetCounts = Pick<QueueResetDone, 'before' | 'after' | 'seatMailBefore' | 'seatMailAfter' | 'dropped'>;
export type InboxBeat = { pid: number; host: string; sessionId: string; startedAt: string; beatAt: string };
export interface MailSweepResult {
  handsClosed: number[];
  questionsClosed: number[];
}
export interface QueueFacts {
  ackedIds: number[];
  reset: QueueResetSignal | null;
}

export type HqMailRestRequest =
  | { op: 'sweep' | 'check-gates'; hands: readonly GateQuery[]; questions: readonly GateQuery[] }
  | { op: 'park-check' }
  | { op: 'queue'; ids: readonly number[] }
  | { op: 'reset-done'; at: string; counts: ResetCounts }
  | { op: 'inbox-beat'; beat: InboxBeat }
  | { op: 'bus-digest' }
  | { op: 'bus-ack'; blocks: readonly Pick<SeatSpacesDigest['blocks'][number], 'space' | 'ackTo'>[] };

export type HqMailRestPort = (seat: string, request: HqMailRestRequest) => unknown;
