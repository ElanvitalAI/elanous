import {
  readJsonlTail, type JsonlTailKind, type JsonlTailRead, type JsonlTailState,
} from '../kit/incremental-tail/index.js';
import type { SerializedMessage } from './index.js';

export { TAIL_FINGERPRINT_BYTES } from '../kit/incremental-tail/index.js';
export type SessionTailState = JsonlTailState<SerializedMessage>;
export type SessionTailKind = JsonlTailKind;
export type SessionTailRead = Omit<JsonlTailRead<SerializedMessage>, 'bytesRead'>;

function parseRow(text: string): SerializedMessage | null {
  if (!text.trim()) return null;
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === 'object' ? parsed as SerializedMessage : null;
  } catch {
    return null;
  }
}

/** Read the session store incrementally, keeping the session's tolerant decoding policy. */
export function readSessionTail(file: string, previous?: SessionTailState | null): SessionTailRead {
  return readJsonlTail(file, previous, {
    decode: parseRow,
    decodeTrailing: parseRow,
    ignoreOpenError: () => true,
  });
}
