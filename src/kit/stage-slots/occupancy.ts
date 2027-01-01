/** The conductor's single definition of a placed batch that still occupies a fleet slot. */
export interface FleetBatchSlotState {
  adopted?: { endedAt?: string };
  unread?: unknown;
  shipping?: unknown;
  splitPending?: unknown;
}

export const batchTakesFleetSlot = (batch: FleetBatchSlotState): boolean =>
  !batch.adopted?.endedAt && !batch.unread && !batch.shipping && !batch.splitPending;
