/** The page's side of TERMINAL-PICTURE-ROAD (src/els/picture-road/wire.ts): a pasted picture goes through the terminal it was pasted
 *  into, to the els that said it takes one. Nothing is written before els answered, and nothing after it stopped answering. */
import { createRoadReader, frame, ROAD_PART_BYTES, type RoadNo, type RoadSaid } from '../../../../../src/els/picture-road/wire';

export type RoadResult = { ok: true; computer: string } | { ok: false; why: RoadNo | 'no-answer' };

/** els answers at once; this is the slowest line, not els. */
export const ANSWER_MS = 3_000;
const SILENT_MS = 15_000;
/** Parts on their way at a time. Few on a slow line, so a typed key does not wait behind the picture; more while answers come fast. */
const FIRST = 4, LEAST = 2, MOST = 16, FAST_MS = 400;

function base64(bytes: Uint8Array): string {
  let text = '';
  for (const byte of bytes) text += String.fromCharCode(byte);
  return btoa(text);
}

/** `write` puts text into the terminal as typed; it rejects when the connection is gone. */
export function createPictureRoad(write: (data: string) => Promise<unknown>) {
  let next = 1;
  let hear: ((said: RoadSaid) => void) | null = null;
  let lost: (() => void) | null = null;
  const reader = createRoadReader((said) => hear?.(said));
  return {
    /** Everything the terminal shows, in order. */
    seen: reader.seen,
    /** An els on the other side takes a picture right now. */
    open: () => reader.offer() !== null,
    /** The connection is gone: the picture on its way is, too. */
    lost() { reader.forget(); lost?.(); },
    async send(file: Blob, progress: (percent: number) => void = () => {}): Promise<RoadResult> {
      const id = reader.offer();
      if (!id) return { ok: false, why: 'no-answer' };
      if (hear) return { ok: false, why: 'busy' };
      const transfer = next++;
      const parts = Math.ceil(file.size / ROAD_PART_BYTES);
      return new Promise<RoadResult>((resolve) => {
        let sent = 0, taken = 0, most = FIRST, over = false, reading = false;
        const at: number[] = [];
        let timer: ReturnType<typeof setTimeout>;
        const end = (result: RoadResult) => { if (over) return; over = true; clearTimeout(timer); hear = null; lost = null; resolve(result); };
        const wait = (ms: number, why: RoadNo | 'no-answer') => { clearTimeout(timer); timer = setTimeout(() => end({ ok: false, why }), ms); };   // wait-reason: a line or an els that went silent must end the sending
        const put = (data: string) => { void write(data).catch(() => end({ ok: false, why: 'broken' })); };
        const more = async () => {
          if (reading) return;
          reading = true;
          while (!over && sent < parts && sent - taken < most) {
            const bytes = new Uint8Array(await file.slice(sent * ROAD_PART_BYTES, (sent + 1) * ROAD_PART_BYTES).arrayBuffer());
            if (over) break;
            at[sent] = Date.now();
            put(frame(id, 'part', transfer, sent, base64(bytes)));
            sent += 1;
          }
          reading = false;
        };
        lost = () => end({ ok: false, why: 'broken' });
        hear = (said) => {
          if (said.id !== id || said.rest[0] !== String(transfer)) return;
          if (said.word === 'no') {
            const why = (said.rest[1] ?? 'broken') as RoadNo;
            // els closes and waits for this word: whatever would come later would be typed into the shell behind it.
            if (why === 'left') put(frame(id, 'drop', transfer));
            end({ ok: false, why });
          } else if (said.word === 'done') end({ ok: true, computer: said.rest[2] ?? '' });
          else {
            wait(SILENT_MS, 'broken');
            if (said.word === 'got') {
              const before = taken;
              taken = Math.ceil(Number(said.rest[1]) / ROAD_PART_BYTES);
              if (taken > before) most = Date.now() - at[taken - 1]! < FAST_MS ? Math.min(MOST, most + 1) : Math.max(LEAST, Math.floor(most / 2));
              progress(Math.round((taken / parts) * 100));
            }
            void more();
          }
        };
        wait(ANSWER_MS, 'no-answer');
        put(frame(id, 'ask', transfer, file.size));
      });
    },
  };
}
