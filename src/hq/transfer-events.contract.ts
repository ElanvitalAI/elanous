/** A verified lease transition, even if later service reconciliation fails. */
export interface HqTransferEvent {
  at: string;
  actor: string;
  direction: 'promote' | 'handback';
  from: string;
  to: string;
  reason: string;
  generation: number;
}

export interface HqTransferEvents {
  append(event: HqTransferEvent): void;
  recent(): HqTransferEvent[];
}
