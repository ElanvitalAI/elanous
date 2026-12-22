import type { SupplyReceipt } from './ledger.js';

export interface SupplyLaunchCheckInput {
  readonly door: string;
  readonly requisitionId?: string | null;
  readonly receipt?: SupplyReceipt | null;
}

export type SupplyLaunchDecision =
  | {
      readonly ok: true;
      readonly requisitionId: string;
      readonly receiptId: string | null;
    }
  | {
      readonly ok: false;
      readonly refused: string;
    };

/** Refuse launch without a matching issued receipt; an ID alone is not supply. */
export function guardSupplyLaunch(input: SupplyLaunchCheckInput): SupplyLaunchDecision {
  const reqId = typeof input.requisitionId === 'string' ? input.requisitionId.trim() : '';
  if (!reqId) {
    return {
      ok: false,
      refused: `refused [${input.door}]: missing supply requisitionId — every launch requires a supply requisition`,
    };
  }
  if (!input.receipt?.receiptId?.trim()) {
    return {
      ok: false,
      refused: `refused [${input.door}]: supply.launch-without-receipt — issue a matching supply receipt from the goal contract before retrying`,
    };
  }
  if (input.receipt.requisitionId !== reqId) {
    return {
      ok: false,
      refused: `refused [${input.door}]: requisitionId ${reqId} does not match receipt ${input.receipt.receiptId} (${input.receipt.requisitionId})`,
    };
  }
  return {
    ok: true,
    requisitionId: reqId,
    receiptId: input.receipt.receiptId,
  };
}
