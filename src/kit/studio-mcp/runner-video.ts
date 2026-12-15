import { pickVideoSeat, recoverVideoOnSeat, runVideoOnSeat } from '../compute-grant/client.js';
import type { VideoRunner } from './commands/video.js';
import { normalizeSeatsPaths, type SeatGen3dRunnerOptions } from './runner-seat.js';

export function createSeatVideoRunner(options: SeatGen3dRunnerOptions) {
  const paths = normalizeSeatsPaths(options);
  return {
    async recover(input) {
      let refused = 'no-credit';
      for (const seatsPath of paths) {
        const result = await recoverVideoOnSeat({ ...input, seatsPath, fetch: options.fetch });
        if (result.ok) return { mp4_path: result.mp4Path };
        if (result.refusal === 'no-credit') continue;
        refused = result.refusal === 'pending' ? 'recover-pending' : result.refusal;
        if (refused !== 'not-found') break;
      }
      return { refused, request_id: input.requestId };
    },
    async run(input, signal) {
      signal.throwIfAborted();
      const now = (options.now ?? Date.now)();
      let expired = false;
      for (const seatsPath of paths) {
        const picked = pickVideoSeat(seatsPath, now);
        if (!picked.seat) {
          expired ||= picked.refusal === 'seat-ended';
          continue;
        }
        const result = await runVideoOnSeat({ ...input, seatsPath, fetch: options.fetch, now: () => now });
        if (!result.ok) return { refused: result.refusal, ...(result.requestId ? { request_id: result.requestId } : {}) };
        return { mp4_path: result.mp4Path, seconds: result.seconds, left: result.left };
      }
      return { refused: expired ? 'seat-ended' : 'no-credit' };
    },
  } satisfies VideoRunner;
}
