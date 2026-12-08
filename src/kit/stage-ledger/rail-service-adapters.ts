const SCHEMA = 'rail-park@1';

interface RailParkIdentity {
  readonly schema: typeof SCHEMA;
  readonly service: string;
  readonly workId: string;
  readonly startedVersion: string;
}

interface RailParkPosition extends RailParkIdentity {
  readonly epoch: number;
  readonly checkpointRef: string | null;
}

/** Receipts name the parked epoch and checkpoint, not the position after applying them. */
export type RailParkReceipt = RailParkPosition & (
  | { readonly kind: 'terminal'; readonly resultRef: string }
  | { readonly kind: 'resume'; readonly checkpointRef: string }
  | { readonly kind: 'requeue' }
);

type Receipt<Kind extends RailParkReceipt['kind']> = Extract<RailParkReceipt, { readonly kind: Kind }>;

/** One JSON row per service/workId. Commit the disposition and its receipt together. */
export type RailParkWork = RailParkPosition & (
  | { readonly state: 'parked'; readonly receipt: null }
  | { readonly state: 'terminal'; readonly receipt: Receipt<'terminal'> }
  | { readonly state: 'resumed'; readonly checkpointRef: string; readonly receipt: Receipt<'resume'> }
  | { readonly state: 'requeued'; readonly checkpointRef: null; readonly receipt: Receipt<'requeue'> }
);

export type RailParkReconciliation = {
  readonly effect: 'applied' | 'duplicate' | 'mismatch' | 'conflict';
  readonly work: RailParkWork;
};

function samePosition(a: RailParkPosition, b: RailParkPosition): boolean {
  return a.schema === b.schema && a.service === b.service && a.workId === b.workId
    && a.startedVersion === b.startedVersion && a.epoch === b.epoch && a.checkpointRef === b.checkpointRef;
}

/** Pure reconciliation; callers persist the replacement only on `applied`. */
export function reconcileRailParkReceipt(work: RailParkWork, receipt: RailParkReceipt): RailParkReconciliation {
  const prior = work.receipt;
  if (!samePosition(prior ?? work, receipt)) return { effect: 'mismatch', work };
  if (prior) {
    const duplicate = prior.kind === receipt.kind
      && (prior.kind !== 'terminal' || (receipt.kind === 'terminal' && prior.resultRef === receipt.resultRef));
    return { effect: duplicate ? 'duplicate' : 'conflict', work };
  }

  switch (receipt.kind) {
    case 'terminal':
      return { effect: 'applied', work: { ...work, state: 'terminal', receipt } };
    case 'resume':
      return { effect: 'applied', work: {
        ...work, state: 'resumed', epoch: work.epoch + 1, checkpointRef: receipt.checkpointRef, receipt,
      } };
    case 'requeue':
      return { effect: 'applied', work: {
        ...work, state: 'requeued', epoch: work.epoch + 1, checkpointRef: null, receipt,
      } };
  }
}
