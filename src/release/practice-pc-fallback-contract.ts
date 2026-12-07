export interface PracticePcFallbackPolicy {
  hostId: string;
  vmIds?: readonly [string, string, string];
  closesAt: string;
  version: string;
}

interface EvidenceRecord {
  at: string;
  attachment: string;
}

export type PracticePcFallbackEvent =
  | (EvidenceRecord & { kind: 'practice-pcs-arrived' })
  | (EvidenceRecord & {
    kind: 'desktop-smoke';
    hostId: string;
    vmId: string;
    version: string;
    install: 'passed' | 'failed';
    launch: 'passed' | 'failed';
  });

export interface PracticePcFallbackVerdict {
  outcome: 'practice-pcs-arrived' | 'fallback-ready' | 'pending';
  passedVmIds: string[];
  missingVmIds: string[];
}

export type EvaluatePracticePcFallback = (
  policy: PracticePcFallbackPolicy,
  events: readonly PracticePcFallbackEvent[],
) => PracticePcFallbackVerdict;
