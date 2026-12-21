// Shared by the daemon and PWA. Keep this contract free of runtime dependencies.
export const OUTPUT_CARD_KIND = 'rtcu.output-card@1';
export const REPLAY_LABEL = 'View process';

export type OutputCardStatus = 'done' | 'failed' | 'needs-human';

/** Where this run sits in the run ledger. Supplied by the host, never parsed from the utterance. */
export interface OutputRunRef {
  readonly graph: string;
  readonly run: string;
  readonly node: string;
}

type Door = 'recipe' | 'weave' | 'video';
export interface CardButton { readonly door: Door; readonly label: string; readonly runId: string; readonly disabled: boolean }

export interface OutputCard {
  readonly ref: OutputRunRef;
  readonly buttons: readonly CardButton[];
  readonly irreversible: readonly string[];
  readonly kind: typeof OUTPUT_CARD_KIND;
  readonly status: OutputCardStatus;
  readonly title: string;
  readonly app: string;
  /** One line. For a failed / needs-human card, the outcome in words. */
  readonly result: string;
  readonly evidence: {
    readonly mode: string;
    readonly steps: number;
    readonly frameHashes: readonly string[];
    readonly stopReason: string;
    readonly startedAt: string | null;
    readonly endedAt: string | null;
  };
  readonly replay: { readonly label: typeof REPLAY_LABEL; readonly href: string };
  /** Present exactly when status is not «done». */
  readonly blocked?: { readonly what: string; readonly humanAction: string };
  readonly focus: { readonly before: string; readonly after: string; readonly changed: boolean };
}
