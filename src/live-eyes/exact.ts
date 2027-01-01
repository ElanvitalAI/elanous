// LIVE-EYES-SMALL-PRINT — exact small-print reading by the existing agent from one sharp, privacy-covered picture.
// Never guesses from the live stream and never calls a second paid model.

export type ExactReadFailureReason =
  | 'unreadable'
  | 'capture-failed'
  | 'timeout'
  | 'empty-answer'
  | 'aborted';

export interface ExactPictureInput {
  readonly mime: 'image/png' | 'image/jpeg';
  readonly bytes: Uint8Array;
  readonly capturedAtMs: number;
  readonly windowId: string;
  readonly windowLabel?: string;
}

export interface AgentPictureReaderResult {
  readonly readable: boolean;
  readonly words?: string;
  readonly reason?: string;
}

export type AgentPictureReader = (
  input: {
    readonly question: string;
    readonly picture: ExactPictureInput;
    readonly signal?: AbortSignal;
  },
) => Promise<AgentPictureReaderResult>;

export interface ExactReadRequest {
  readonly question: string;
  readonly picture: ExactPictureInput;
  readonly questionWindowId: string;
  readonly questionAtMs: number;
  readonly readWithAgent: AgentPictureReader;
  readonly signal?: AbortSignal;
}

export type ExactReadOutcome =
  | {
      readonly ok: true;
      readonly readable: true;
      readonly words: string;
      readonly voiceText: string;
      readonly cardText: string;
      readonly windowChanged: boolean;
      readonly capturedAtMs: number;
      readonly windowLabel: string;
    }
  | {
      readonly ok: false;
      readonly readable: false;
      readonly words: null;
      readonly voiceText: string;
      readonly cardText: string;
      readonly reason: ExactReadFailureReason;
      readonly windowChanged: boolean;
    };

export const AWAITING_SHARP_VOICE = 'let me look closely';
export const UNREADABLE_SHARP_VOICE = 'I cannot read that clearly from the sharp picture either.';
export const UNREADABLE_SHARP_CARD = 'Could not read the sharp picture clearly.';

const EXACT_PATTERNS: readonly RegExp[] = [
  /\bexact(?:ly)?\b/i,
  /\bsmall\s*(?:print|text|line|letters?|font)\b/i,
  /\bfine\s*print\b/i,
  /\b\d+\s*(?:px|pixel|pt)\b/i,
  /\bwhat\s+(?:does|do)\s+(?:that|this|the)\b.*\bsay\b/i,
  /\bread\s+(?:that|this|the)\b.*\b(?:line|text|words?|amount|number|price|total|fee|label)\b/i,
  /\b(?:amount|price|total|fee|serial|code|number|wording|words)\b/i,
  /\bhow\s+much\b/i,
  /작은\s*(?:글씨|글자|줄)/,
  /(?:금액|가격|요금|합계)(?:이|은|가|는|을|를)?\s*(?:얼마|뭐|무엇)/,
  /정확히|정확한\s*(?:문구|글자|금액|숫자)/,
  /뭐라고\s*(?:써|적혀|나와)/,
];

/**
 * Returns true only when the person is asking for exact words, an amount, or small print.
 * Plain visual questions (e.g. "what colour is this button") return false and take no extra picture.
 */
export function needsSharpReading(question: string): boolean {
  const trimmed = question.trim();
  if (!trimmed) return false;
  return EXACT_PATTERNS.some((pattern) => pattern.test(trimmed));
}

function formatMomentLabel(capturedAtMs: number, windowLabel: string): string {
  const iso = new Date(capturedAtMs).toISOString();
  const hhmmss = iso.slice(11, 19);
  return `${windowLabel} at ${hhmmss} UTC`;
}

/**
 * Reads exact words from one full-resolution, privacy-covered picture using the existing agent.
 * Never invents or falls back to guessed words when the picture is unreadable or the read fails.
 */
export async function readExactFromPicture(req: ExactReadRequest): Promise<ExactReadOutcome> {
  const windowChanged = req.picture.windowId !== req.questionWindowId;
  const windowLabel = req.picture.windowLabel?.trim() || req.picture.windowId;

  if (req.signal?.aborted) {
    return {
      ok: false,
      readable: false,
      words: null,
      voiceText: UNREADABLE_SHARP_VOICE,
      cardText: UNREADABLE_SHARP_CARD,
      reason: 'aborted',
      windowChanged,
    };
  }

  if (req.picture.bytes.byteLength === 0) {
    return {
      ok: false,
      readable: false,
      words: null,
      voiceText: UNREADABLE_SHARP_VOICE,
      cardText: UNREADABLE_SHARP_CARD,
      reason: 'capture-failed',
      windowChanged,
    };
  }

  let result: AgentPictureReaderResult;
  try {
    result = await req.readWithAgent({
      question: req.question,
      picture: req.picture,
      signal: req.signal,
    });
  } catch (err) {
    const aborted = req.signal?.aborted || (err instanceof Error && err.name === 'AbortError');
    return {
      ok: false,
      readable: false,
      words: null,
      voiceText: UNREADABLE_SHARP_VOICE,
      cardText: UNREADABLE_SHARP_CARD,
      reason: aborted ? 'aborted' : 'unreadable',
      windowChanged,
    };
  }

  // A reader may finish after the person interrupted the request. Never publish its
  // stale answer, even if the reader does not itself honour the abort signal.
  if (req.signal?.aborted) {
    return {
      ok: false,
      readable: false,
      words: null,
      voiceText: UNREADABLE_SHARP_VOICE,
      cardText: UNREADABLE_SHARP_CARD,
      reason: 'aborted',
      windowChanged,
    };
  }

  const readable = result?.readable === true;
  const words = typeof result?.words === 'string' ? result.words.trim() : '';
  if (!readable || !words) {
    return {
      ok: false,
      readable: false,
      words: null,
      voiceText: UNREADABLE_SHARP_VOICE,
      cardText: UNREADABLE_SHARP_CARD,
      reason: readable ? 'empty-answer' : 'unreadable',
      windowChanged,
    };
  }

  const answerText = windowChanged
    ? `From ${formatMomentLabel(req.picture.capturedAtMs, windowLabel)}: ${words}`
    : words;

  return {
    ok: true,
    readable: true,
    words,
    voiceText: answerText,
    cardText: answerText,
    windowChanged,
    capturedAtMs: req.picture.capturedAtMs,
    windowLabel,
  };
}
