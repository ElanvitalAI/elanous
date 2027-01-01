// Shared by the daemon and PWA. Keep this contract free of runtime dependencies.
export const OUTPUT_CARD_KIND = 'rtcu.output-card@1';
export const REPLAY_LABEL = 'View process';

export type LayerCounts = Readonly<Record<'api' | 'dom' | 'a11y' | 'screen', number>>;

/** Old cards have no layer evidence; never present that as four measured zeroes. */
export function outputCardLayerRow(counts?: LayerCounts): string {
  if (!counts) return 'Layers: unavailable';
  return (['api', 'dom', 'a11y', 'screen'] as const).map(layer => {
    const n = counts[layer];
    return `${layer} ${Number.isSafeInteger(n) && n >= 0 ? n : '?'}`;
  }).join(' · ');
}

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
  /** Present only when the host requested delivery to an explicit Telegram recipient. */
  readonly telegram?: 'sent' | 'failed';
  readonly ref: OutputRunRef;
  readonly buttons: readonly CardButton[];
  readonly irreversible: readonly string[];
  readonly kind: typeof OUTPUT_CARD_KIND;
  readonly status: OutputCardStatus;
  readonly title: string;
  readonly app: string;
  /** One line. For a failed / needs-human card, the outcome in words. */
  readonly result: string;
  /** What the hand drew, as a picture the person can attach to a message, and one line about where it stands. */
  readonly picture?: { readonly src: string; readonly note: string };
  /** Per-computer results in the order supplied by the run. */
  readonly placeLines?: readonly string[];
  readonly evidence: {
    readonly mode: string;
    /** Completed provider steps, including preview steps when mode is dry-run. */
    readonly layerCounts?: LayerCounts;
    /** The picked layer and its explanation for each attempted recipe step. */
    readonly layerDetails?: readonly string[];
    readonly screenWarning?: string;
    readonly steps: number;
    /** Argument-free step summaries in recorded order; absent on older cards. */
    readonly stepLines?: readonly string[];
    /** The surfaces that worked under this run number, e.g. «chat 2 · browser 1 · screen 1». Absent on older cards. */
    readonly surfaces?: string;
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
