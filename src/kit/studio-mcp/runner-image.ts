import { open, unlink } from 'node:fs/promises';
import { readSeats, runImageOnSeat, seatBadge } from '../compute-grant/client.js';
import { normalizeSeatsPaths } from './runner-seat.js';
import type { ImageRunner } from './commands/image.js';

const pngMagic = Buffer.from('89504e470d0a1a0a', 'hex');

async function isPng(path: string) {
  const file = await open(path, 'r');
  try {
    const header = Buffer.alloc(pngMagic.length);
    await file.read(header);
    return header.equals(pngMagic);
  } finally {
    await file.close();
  }
}

type BaseOptions = Pick<Parameters<typeof runImageOnSeat>[0], 'fetch' | 'now'>;
export type SeatImageRunnerOptions = BaseOptions & {
  seatsPath?: string;
  seatsPaths?: readonly string[];
  runImage?: typeof runImageOnSeat;
};

export function createSeatImageRunner(options: SeatImageRunnerOptions): ImageRunner {
  const seatsPaths = normalizeSeatsPaths({ seatsPath: options.seatsPath, seatsPaths: options.seatsPaths });
  return {
    async run(input, signal) {
      signal.throwIfAborted();
      const start = performance.now();
      const now = (options.now ?? Date.now)();
      // A single file goes straight to the client. Only scan to choose between files.
      let chosenPath: string | undefined = seatsPaths[0];
      if (seatsPaths.length > 1) {
        let hasExpired = false;
        chosenPath = seatsPaths.find((path) => {
          const llmSeats = readSeats(path).filter((s) => Boolean(s.llm));
          if (llmSeats.some((s) => !s.until || Date.parse(s.until) > now)) return true;
          if (llmSeats.length > 0) hasExpired = true;
          return false;
        });
        if (!chosenPath && hasExpired) return { refused: 'seat-ended' };
      }
      if (!chosenPath) return { refused: 'no-credit' };
      const runImage = options.runImage ?? runImageOnSeat;
      const result = await runImage({
        seatsPath: chosenPath,
        ...(options.fetch ? { fetch: options.fetch } : {}),
        ...input,
        now: () => now,
      });
      if (!result.ok) return { refused: result.refusal };
      if (!await isPng(result.path)) {
        await unlink(result.path);
        return { refused: 'engine-unavailable' };
      }
      const seconds = (performance.now() - start) / 1000;
      // Cost is not a balance. A missing or malformed badge must not trigger a paid retry.
      const badge = result.seat && await seatBadge(result.seat, options.fetch, () => new Date((options.now ?? Date.now)())).catch(() => undefined);
      const left = badge?.ok && badge.badge.left;
      return {
        png_path: result.path, seconds,
        ...(typeof left === 'string' && /^\$?\d+(?:\.\d+)?(?: credits?)?$/.test(left) ? { left } : {}),
      };
    },
  };
}
