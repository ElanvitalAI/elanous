// LIVE-EYES-SMALL-PRINT — PWA coordinator for sharp-picture small-print reading.
// Requests one full-resolution, privacy-covered picture via apps/pwa/src/lib/look-at-this.ts (handled by apps/desktop/src/features/look/index.ts),
// says "let me look closely" while waiting, and keeps voice + card in sync with the existing agent's reading.
import {
  AWAITING_SHARP_VOICE,
  UNREADABLE_SHARP_CARD,
  UNREADABLE_SHARP_VOICE,
  needsSharpReading,
  readExactFromPicture,
  type AgentPictureReader,
  type ExactPictureInput,
  type ExactReadFailureReason,
} from '../../../../../src/live-eyes/exact';
import {
  LOOK_PICTURE_EVENT,
  askForPicture,
  lookPictureOf,
  type LookPicture,
} from '../look-at-this';
import { randomId } from '../random-id';
import { LIVE_ID } from './frames';

const DEFAULT_SHARP_WAIT_MS = 6000; // not-policy: // wait-reason: wait for desktop look window to return one covered sharp picture

export interface SharpPictureCaptureResult {
  readonly ok: boolean;
  readonly picture?: ExactPictureInput;
  readonly reason?: 'timeout' | 'capture-failed' | 'aborted';
}

export type SharpPictureCapturer = (input: {
  readonly id: string;
  readonly signal?: AbortSignal;
}) => Promise<SharpPictureCaptureResult>;

export interface SharpReadingCallbacks {
  readonly onVoice?: (text: string) => void;
  readonly onCard?: (text: string | null) => void;
}

export interface LiveQuestionInput {
  readonly question: string;
  readonly streamAnswer?: string;
  readonly questionWindowId: string;
  readonly questionAtMs?: number;
  readonly signal?: AbortSignal;
}

export type LiveQuestionResult =
  | {
      readonly kind: 'plain-stream';
      readonly pictureTaken: false;
      readonly voiceText: string;
      readonly cardText: string | null;
      readonly exactWords: null;
    }
  | {
      readonly kind: 'sharp-read';
      readonly pictureTaken: true;
      readonly readable: true;
      readonly exactWords: string;
      readonly voiceText: string;
      readonly cardText: string;
      readonly windowChanged: boolean;
      readonly capturedAtMs: number;
      readonly windowLabel: string;
    }
  | {
      readonly kind: 'unreadable';
      readonly pictureTaken: true;
      readonly readable: false;
      readonly exactWords: null;
      readonly voiceText: string;
      readonly cardText: string;
      readonly reason: ExactReadFailureReason;
      readonly windowChanged: boolean;
    };

export interface SharpCoordinatorDeps {
  readonly readWithAgent: AgentPictureReader;
  readonly capturePicture?: SharpPictureCapturer;
  readonly now?: () => number;
  readonly waitMs?: number;
  readonly callbacks?: SharpReadingCallbacks;
}

/**
 * Default browser/PWA capturer that requests one covered picture from the desktop look feature
 * via `askForPicture(id)` and awaits the matching `LOOK_PICTURE_EVENT`.
 */
export function createBrowserSharpCapturer(opts: {
  readonly now?: () => number;
  readonly waitMs?: number;
  readonly getWindowId?: () => { readonly windowId: string; readonly windowLabel?: string };
} = {}): SharpPictureCapturer {
  const now = opts.now ?? (() => Date.now());
  const waitMs = opts.waitMs ?? DEFAULT_SHARP_WAIT_MS;

  return async ({ id, signal }) => {
    if (signal?.aborted) return { ok: false, reason: 'aborted' };
    if (typeof window === 'undefined') return { ok: false, reason: 'capture-failed' };

    return new Promise<SharpPictureCaptureResult>((resolve) => {
      let settled = false;
      const cleanup = () => {
        window.removeEventListener(LOOK_PICTURE_EVENT, onPicture as EventListener);
        signal?.removeEventListener('abort', onAbort);
        clearTimeout(timer);
      };
      const finish = (res: SharpPictureCaptureResult) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(res);
      };
      const onAbort = () => finish({ ok: false, reason: 'aborted' });
      const onPicture = async (ev: Event) => {
        const detail = (ev as CustomEvent).detail;
        const parsed: LookPicture | null = lookPictureOf(detail);
        if (!parsed || parsed.id !== id) return;
        if (!parsed.file || parsed.why) {
          finish({ ok: false, reason: 'capture-failed' });
          return;
        }
        try {
          const buf = new Uint8Array(await parsed.file.arrayBuffer());
          const win = parsed.view
            ? { windowId: parsed.view.id, windowLabel: parsed.view.title }
            : opts.getWindowId?.() ?? { windowId: 'current-window' };
          finish({
            ok: true,
            picture: {
              mime: parsed.file.type === 'image/jpeg' ? 'image/jpeg' : 'image/png',
              bytes: buf,
              capturedAtMs: now(),
              windowId: win.windowId,
              windowLabel: win.windowLabel,
            },
          });
        } catch {
          finish({ ok: false, reason: 'capture-failed' });
        }
      };

      // wait-reason: bound how long the voice waits on a missing desktop look-picture event
      const timer = setTimeout(() => finish({ ok: false, reason: 'timeout' }), waitMs);
      window.addEventListener(LOOK_PICTURE_EVENT, onPicture as EventListener);
      signal?.addEventListener('abort', onAbort, { once: true });
      askForPicture(id);
    });
  };
}

/**
 * Coordinates live-talk questions that may need exact small-print reading.
 * Coalesces repeated identical in-flight requests and cleans up cleanly on abort/interruption.
 */
export class SharpReadingCoordinator {
  private readonly readWithAgent: AgentPictureReader;
  private readonly capturePicture: SharpPictureCapturer;
  private readonly now: () => number;
  private readonly callbacks: SharpReadingCallbacks;
  private inFlight = new Map<string, { promise: Promise<LiveQuestionResult>; signal?: AbortSignal }>();

  constructor(deps: SharpCoordinatorDeps) {
    this.readWithAgent = deps.readWithAgent;
    this.now = deps.now ?? (() => Date.now());
    this.capturePicture =
      deps.capturePicture ??
      createBrowserSharpCapturer({ now: this.now, waitMs: deps.waitMs });
    this.callbacks = deps.callbacks ?? {};
  }

  async ask(input: LiveQuestionInput): Promise<LiveQuestionResult> {
    if (!needsSharpReading(input.question)) {
      const streamText = (input.streamAnswer ?? '').trim();
      if (streamText) this.callbacks.onVoice?.(streamText);
      return {
        kind: 'plain-stream',
        pictureTaken: false,
        voiceText: streamText,
        cardText: null,
        exactWords: null,
      };
    }

    const dedupeKey = `${input.questionWindowId}::${input.question.trim().toLowerCase()}`;
    const existing = this.inFlight.get(dedupeKey);
    if (existing && !existing.signal?.aborted) return existing.promise;

    const run = this.runSharpRead(input).finally(() => {
      if (this.inFlight.get(dedupeKey)?.promise === run) {
        this.inFlight.delete(dedupeKey);
      }
    });
    this.inFlight.set(dedupeKey, { promise: run, signal: input.signal });
    return run;
  }

  private async runSharpRead(input: LiveQuestionInput): Promise<LiveQuestionResult> {
    const questionAtMs = input.questionAtMs ?? this.now();
    this.callbacks.onVoice?.(AWAITING_SHARP_VOICE);
    this.callbacks.onCard?.(AWAITING_SHARP_VOICE);

    const capture = await this.capturePicture({
      id: `${LIVE_ID}${randomId()}`,
      signal: input.signal,
    }).catch((): SharpPictureCaptureResult => ({
      ok: false,
      reason: input.signal?.aborted ? 'aborted' : 'capture-failed',
    }));

    // Capturers may not honour cancellation; an interrupted question must not
    // send a later picture to the agent or publish stale speech and card text.
    if (input.signal?.aborted) {
      return {
        kind: 'unreadable', pictureTaken: true, readable: false, exactWords: null,
        voiceText: UNREADABLE_SHARP_VOICE, cardText: UNREADABLE_SHARP_CARD,
        reason: 'aborted', windowChanged: false,
      };
    }

    if (!capture.ok || !capture.picture) {
      const reason: ExactReadFailureReason = capture.reason ?? 'capture-failed';
      this.callbacks.onVoice?.(UNREADABLE_SHARP_VOICE);
      this.callbacks.onCard?.(UNREADABLE_SHARP_CARD);
      return {
        kind: 'unreadable',
        pictureTaken: true,
        readable: false,
        exactWords: null,
        voiceText: UNREADABLE_SHARP_VOICE,
        cardText: UNREADABLE_SHARP_CARD,
        reason,
        windowChanged: false,
      };
    }

    const outcome = await readExactFromPicture({
      question: input.question,
      picture: capture.picture,
      questionWindowId: input.questionWindowId,
      questionAtMs,
      readWithAgent: this.readWithAgent,
      signal: input.signal,
    });

    if (!input.signal?.aborted) {
      this.callbacks.onVoice?.(outcome.voiceText);
      this.callbacks.onCard?.(outcome.cardText);
    }

    if (!outcome.ok) {
      return {
        kind: 'unreadable',
        pictureTaken: true,
        readable: false,
        exactWords: null,
        voiceText: outcome.voiceText,
        cardText: outcome.cardText,
        reason: outcome.reason,
        windowChanged: outcome.windowChanged,
      };
    }

    return {
      kind: 'sharp-read',
      pictureTaken: true,
      readable: true,
      exactWords: outcome.words,
      voiceText: outcome.voiceText,
      cardText: outcome.cardText,
      windowChanged: outcome.windowChanged,
      capturedAtMs: outcome.capturedAtMs,
      windowLabel: outcome.windowLabel,
    };
  }
}
