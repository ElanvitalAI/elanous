// An app that listens while people talk: words come as they are spoken, a sentence is settled at its pause. The page around the app sends the
// sound in small pieces and reads one long answer, line by line; both are plain requests, so the same doors and checks hold as for the rest.
import { randomUUID } from 'node:crypto';
import type { StreamingSTTOpts, StreamingSTTSession } from '../voice/streaming-stt/streaming-stt-provider.js';
import { debug } from '../debug/log.js';
import { onlySaidIn, sentencesOf } from './said-in.js';

export { sentencesOf };

export interface HearingRules { readonly atOnce: number; readonly sentenceMs: number; readonly longestMs: number }
type Open = (opts: StreamingSTTOpts) => Promise<StreamingSTTSession | null>;
interface Hearing { readonly slug: string; readonly session: StreamingSTTSession; readonly end: () => void; readonly line: (said: Record<string, unknown>) => void; growing: boolean; given: string[]; since: number; told: number; readonly from: number }

const ALIVE_MS = 20_000; // not-policy: a quiet room must not look like a broken line
const PIECE_MOST = 320_000; // not-policy: ten seconds of sound in one request

const FOLLOWED_BY = 8; // not-policy: letters after a full stop that show the sentence is over, not still being corrected
const pairs = (text: string): string[] => { const bare = text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ''); return bare.length < 2 ? [bare] : Array.from({ length: bare.length - 1 }, (_, i) => bare.slice(i, i + 2)); };
const SAME = 0.6; // not-policy: how much of two wordings is alike when the ear corrected one sentence
function alike(a: string, b: string): boolean {
  const left = pairs(a), right = pairs(b);
  let both = 0;
  for (const one of left) { const at = right.indexOf(one); if (at >= 0) { both += 1; right.splice(at, 1); } }
  return both / Math.max(left.length, both + right.length) >= SAME;
}
/** Sentences that were not given yet. The ear rewrites earlier words, joins and splits sentences: a count would lose one. */
export function notGiven(done: readonly string[], given: readonly string[]): string[] {
  const left = [...given];
  return done.filter((one) => { const at = left.findIndex((old) => alike(old, one)); if (at >= 0) left.splice(at, 1); return at < 0; });
}

export function createHearings(open: Open, rules: HearingRules, now: () => number = Date.now) {
  const all = new Map<string, Hearing>();
  return {
    /** null: this computer has no service that hears while people talk; the page then sends whole sentences. */
    async start(slug: string, language?: string): Promise<Response | null> {
      const id = randomUUID();
      let out: ReadableStreamDefaultController<Uint8Array> | null = null;
      const text = new TextEncoder();
      const line = (said: Record<string, unknown>): void => {
        const mine = all.get(id);
        if (mine) mine.told = now();
        try { out?.enqueue(text.encode(`${JSON.stringify(said)}\n`)); } catch { out = null; /* the page is gone; cancel() ends the rest */ }
      };
      const end = (): void => {
        const mine = all.get(id);
        if (!mine) return;
        all.delete(id);
        debug.log('instant-apps', 'hear.end', { slug, ms: now() - mine.from });
        void mine.session.abort().catch(() => {});
        try { out?.close(); } catch { /* already closed by the page */ }
        out = null;
      };
      const session = await open({
        continuous: true,
        ...(language ? { language } : {}),
        onPartial: (heard) => {
          const mine = all.get(id), said = onlySaidIn(heard, language);
          if (!mine || !said) return;
          if (!mine.growing) { mine.growing = true; mine.since = now(); }
          // Talk under a crowd has no pause: a sentence is given as soon as the next one has begun.
          const { done, rest } = sentencesOf(said);
          const fresh = notGiven(done, mine.given);
          const last = done.at(-1);
          while (fresh.length && (rest.length >= FOLLOWED_BY || fresh[0] !== last)) { const one = fresh.shift()!; mine.given.push(one); line({ text: one }); mine.since = now(); }
          const left = [...fresh, rest].join(' ').trim();
          if (left) line({ partial: left });
        },
        onFinal: (heard, heardAs) => {
          const mine = all.get(id), said = onlySaidIn(heard, language);
          const { done, rest } = sentencesOf(said);
          const left = [...notGiven(done, mine?.given ?? []), rest].join(' ').trim();
          if (mine) { mine.growing = false; mine.given = []; }
          if (left) line({ text: left, ...(heardAs ? { language: heardAs } : {}) });
        },
        onError: (error) => { debug.log('instant-apps', 'hear.failed', { slug, error: String(error).slice(0, 160) }, { level: 'warn' }); line({ error: 'speech' }); end(); },
        onClose: end,
      });
      if (!session) return null;
      if (all.size >= rules.atOnce) all.values().next().value?.end();
      all.set(id, { slug, session, end, line, growing: false, given: [], since: now(), told: now(), from: now() });
      const body = new ReadableStream<Uint8Array>({ start(controller) { out = controller; line({ id }); }, cancel: end });
      debug.log('instant-apps', 'hear.start', { slug });
      return new Response(body, { headers: { 'content-type': 'application/x-ndjson; charset=utf-8', 'cache-control': 'no-store', 'x-accel-buffering': 'no' } });
    },
    push(slug: string, id: string, pcm: Uint8Array): boolean {
      const mine = all.get(id);
      if (!mine || mine.slug !== slug || pcm.byteLength > PIECE_MOST || pcm.byteLength % 2) return false;
      if (now() - mine.from > rules.longestMs) { mine.line({ error: 'too-long' }); mine.end(); return false; }
      mine.session.pushAudio(Buffer.from(pcm));
      // Music under the voices leaves no pause: the sentence is settled after a while all the same.
      if (mine.growing && now() - mine.since > rules.sentenceMs) { mine.growing = false; mine.session.commit?.(); }
      if (now() - mine.told > ALIVE_MS) mine.line({ alive: true });
      return true;
    },
    stop(slug: string, id: string): void { const mine = all.get(id); if (mine?.slug === slug) mine.end(); },
  };
}
export type Hearings = ReturnType<typeof createHearings>;
