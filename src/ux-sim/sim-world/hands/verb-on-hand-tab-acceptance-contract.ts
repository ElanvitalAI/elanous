interface Receipt {
  readonly head: string;
  readonly href: string;
  readonly completedAt: number;
}

export interface PregateReceipt extends Receipt {
  readonly kind: 'pregate';
  readonly level: 'L1' | 'L2';
  readonly verdict: 'GREEN' | 'RED';
}

export interface HandRunReceipt extends Receipt {
  readonly kind: 'hand-run';
  readonly runtime: 'codex' | 'eln';
  readonly graph: string;
  readonly runId: string;
  readonly startedAt: number;
  readonly status: 'done' | 'failed';
  readonly mode: 'direct' | 'shadow';
  readonly newFlags: readonly string[];
}

export type AcceptanceEvent = PregateReceipt | HandRunReceipt;
export type AcceptanceResult =
  | { readonly ok: true; readonly record: string }
  | { readonly ok: false; readonly reason: string };

export type EvaluateAcceptance = (head: string, events: readonly AcceptanceEvent[]) => AcceptanceResult;
