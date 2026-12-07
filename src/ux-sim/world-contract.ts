/** Shared input and receipt for the world regression target runner. */
export type SuiteTarget = 'sim' | 'real';

export interface SuiteCase {
  readonly id: string;
  readonly worldFile: string;
  readonly scenarioFile: string;
  readonly baselineFile: string;
}

export interface SuiteReceipt {
  readonly pass: boolean;
  readonly steps: readonly {
    readonly id: string;
    readonly outcome: string;
    readonly invariant: string;
    readonly durationMs: number | null;
  }[];
  readonly eventKinds: readonly string[];
}

/** World observations consumed by the regression receipt projection. */
export interface SuiteObservation {
  readonly event: string;
  readonly verdict: string;
  readonly gateOutcome?: string;
  readonly invariant?: 'pass' | 'fail' | 'unmeasured';
  readonly durationMs?: number | null;
}

export interface SuiteWorldResult {
  readonly pass: boolean;
  readonly observations: readonly SuiteObservation[];
  readonly recovery?: {
    readonly observations: readonly {
      readonly kind: string;
      readonly recoveryVerdict: string;
      readonly recoveredAtMs: number | null;
      readonly recoveryMs: number | null;
    }[];
    readonly timeline: readonly { readonly kind: string }[];
  };
}

export interface SuiteRunOptions {
  readonly folder: string;
  readonly target: SuiteTarget;
  readonly updateBaseline?: boolean;
  /** The target adapter owns isolation, lifecycle, and execution. */
  readonly run?: (item: SuiteCase, target: SuiteTarget) => Promise<SuiteReceipt>;
}
