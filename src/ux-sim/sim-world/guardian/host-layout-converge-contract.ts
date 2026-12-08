export interface HostLayoutReceipt {
  readonly host: string;
  readonly moved: readonly { from: string; to: string }[];
  readonly deleted: readonly {
    path: string;
    recovery: 'reinstallable' | 'protected' | 'unknown';
  }[];
}

export type HostLayoutEvent =
  | { kind: 'pull-request-merged'; pr: number }
  | { kind: 'layout-converge-receipt'; receipt: HostLayoutReceipt };

export interface HostLayoutEvidence {
  readonly pass: boolean;
  readonly receipts: readonly HostLayoutReceipt[];
  readonly missingHosts: readonly string[];
  readonly prematureHosts: readonly string[];
  readonly unexpectedHosts: readonly string[];
  readonly unsafeDeletionCount: number;
}
