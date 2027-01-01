// SAVED-THINGS — a voice memo: the sound is recorded here and stays on this computer. Only when the person asks for words does it go through
// the one speech door every dictation uses (/v1/voice/transcribe), piece by piece.
import { startVoiceCapture } from '@/voice/voice-capture';
import { SAVED_CHANGED, savedCall, savedKey, savedPost, savedUrl, SavedNotHere, SavedProblem, type Fetcher, type SavedConfig, type SavedThing } from './saved-client';

const RATE = 16_000;
/** 20 minutes: 38 MB, under what the store takes. The recording ends by itself there and is kept. */
export const LONGEST = 20 * 60;
/** The speech door takes 10 MB at once; five minutes are 9.6. */
const PIECE = 5 * 60 * RATE * 2;

/** Plain sound any player opens, with its true length. */
export function wavOf(chunks: readonly Uint8Array[]): File {
  const size = chunks.reduce((sum, one) => sum + one.byteLength, 0), head = new DataView(new ArrayBuffer(44));
  const word = (at: number, text: string): void => { for (let i = 0; i < 4; i += 1) head.setUint8(at + i, text.charCodeAt(i)); };
  word(0, 'RIFF'); head.setUint32(4, 36 + size, true); word(8, 'WAVE'); word(12, 'fmt '); head.setUint32(16, 16, true); head.setUint16(20, 1, true); head.setUint16(22, 1, true);
  head.setUint32(24, RATE, true); head.setUint32(28, RATE * 2, true); head.setUint16(32, 2, true); head.setUint16(34, 16, true); word(36, 'data'); head.setUint32(40, size, true);
  return new File([head.buffer, ...chunks.map((one) => new Uint8Array(one))], '', { type: 'audio/wav' });
}
export interface Recording { /** Ends it and hands the sound over. */ done: () => Promise<{ file: File; seconds: number }>; /** Ends it and forgets it. */ forget: () => Promise<void> }
/** Asks for the microphone; the computer's own question comes from here. `heard`: seconds so far, and how loud (0 to 1). */
export async function recordMemo(heard: (seconds: number, loud: number) => void, full: () => void): Promise<Recording> {
  const chunks: Uint8Array[] = []; let bytes = 0, loud = 0, frames = 0, over = false;
  const capture = await startVoiceCapture({ onFrame: (pcm) => {
    if (over) return;
    chunks.push(pcm); bytes += pcm.byteLength;
    const view = new Int16Array(pcm.buffer, pcm.byteOffset, pcm.byteLength >> 1); let sum = 0; for (const one of view) sum += one * one;
    loud = Math.max(loud, Math.min(1, Math.sqrt(sum / Math.max(1, view.length)) / 6000)); frames += 1;
    if (frames % 5 === 0) { heard(bytes / (RATE * 2), loud); loud = 0; }
    if (bytes >= LONGEST * RATE * 2) { over = true; full(); }
  } });
  return {
    done: async () => { over = true; await capture.stop(); return { file: wavOf(chunks), seconds: bytes / (RATE * 2) }; },
    forget: async () => { over = true; await capture.stop(); chunks.length = 0; },
  };
}

/** Any sound the browser can play, as the speech door wants it: 16 kHz, one voice. */
async function speechOf(sound: ArrayBuffer): Promise<Uint8Array> {
  const view = new DataView(sound);
  // Our own recording needs no work.
  if (sound.byteLength > 44 && view.getUint32(0) === 0x52494646 && view.getUint32(36) === 0x64617461 && view.getUint16(22, true) === 1 && view.getUint32(24, true) === RATE && view.getUint16(34, true) === 16) return new Uint8Array(sound, 44);
  const read = await new OfflineAudioContext(1, 1, RATE).decodeAudioData(sound), out = new Int16Array(read.length);
  for (let c = 0; c < read.numberOfChannels; c += 1) { const from = read.getChannelData(c); for (let i = 0; i < out.length; i += 1) out[i]! += Math.max(-1, Math.min(1, from[i]!)) * 0x7fff / read.numberOfChannels; }
  return new Uint8Array(out.buffer);
}
const busy = new Map<string, Promise<void>>();
export const beingWritten = (id: string): boolean => busy.has(id);
/** The sound of one memo becomes words under it. Words the person wrote meanwhile stay. */
export function writeDown(config: SavedConfig, id: string, language: 'ko' | 'en', fetcher: Fetcher = fetch): Promise<void> {
  const running = busy.get(id); if (running) return running;
  const work = (async (): Promise<void> => {
    const answer = await fetcher(savedUrl(config, `/sound?id=${encodeURIComponent(id)}`), { headers: savedKey(config) });
    if (!answer.ok) throw new SavedProblem('not-there');
    const speech = await speechOf(await answer.arrayBuffer()), said: string[] = [];
    for (let at = 0; at < speech.byteLength; at += PIECE) {
      const body = new FormData(); body.set('audio', new Blob([new Uint8Array(speech.subarray(at, at + PIECE))]), 'memo.pcm'); body.set('lang', language);
      const got = await fetcher(new URL('/v1/voice/transcribe', config.baseUrl || window.location.origin), { method: 'POST', headers: savedKey(config), body });
      if (!got.ok) throw new SavedProblem('no-words');
      said.push(((await got.json()) as { transcript?: string }).transcript?.trim() ?? '');
    }
    const text = said.filter(Boolean).join('\n\n'); if (!text) throw new SavedProblem('no-speech');
    const now = (await savedCall<{ thing: SavedThing & { body: string } }>(config, `/thing?id=${encodeURIComponent(id)}`, {}, fetcher)).thing;
    if (!now.body.trim()) await savedPost(config, '/change', { id, body: text, version: now.version }, fetcher);
    if (typeof window !== 'undefined') window.dispatchEvent(new Event(SAVED_CHANGED));
  })().finally(() => busy.delete(id));
  busy.set(id, work); return work;
}
export const wordsProblem = (error: unknown): string => error instanceof SavedProblem && error.why === 'no-speech' ? 'No speech was heard in it. The sound is kept.'
  : error instanceof SavedProblem && error.why === 'no-words' || error instanceof SavedNotHere ? 'It could not be written down. The sound is kept; check the speech service in Settings.' : 'It could not be written down. The sound is kept.';
