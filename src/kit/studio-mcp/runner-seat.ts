import { readFileSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import computeGrantPolicy from '../../../graphs/policies/compute-grant.yaml';
import { recoverGen3dOnSeat, runGen3dOnSeat, type SeatEntry } from '../compute-grant/client.js';
import { requestIdPattern, type Gen3dRunner, type Gen3dRunnerResult } from './commands/gen3d.js';
import { studioMcpPolicy, type Gen3dQuality, type Gen3dRefusal, type SeatJobSpec } from './connect.js';

const SEAT_ENDED_CODES = new Set(['unknown-seat', 'seat-revoked', 'grant-revoked', 'grant-expired', 'not-yet-open']);
const RECOVER_REFUSALS = new Set([
  'no-credit', 'seat-ended', 'engine-unavailable', 'not-found',
  'recover-pending', 'recover-expired', 'recover-exhausted', 'recover-unsupported', 'recover-failed', 'run-failed',
]);

export type SeatGen3dRunnerResult =
  | Exclude<Gen3dRunnerResult, { refused: Gen3dRefusal; detail?: string }>
  | { refused: Gen3dRefusal; detail?: string; request_id?: string; minutes?: number };

export type SeatGen3dRecoverResult =
  | { glb_path: string; engine: 'meshy'; source: 'seat' }
  | { refused: string; request_id?: string };

export interface SeatGen3dRunner extends Gen3dRunner {
  run(
    input: { image_path?: string; prompt?: string; quality: Gen3dQuality; out_dir: string },
    signal: AbortSignal,
  ): Promise<SeatGen3dRunnerResult>;
  recover(input: { requestId: string; outDir: string }): Promise<SeatGen3dRecoverResult>;
}

export type PickSeatJobResult =
  | { ok: true; job: SeatJobSpec }
  | { ok: false; refusal: 'no-credit' | 'seat-ended' };

export interface SeatGen3dRunnerOptions {
  /** Existing class seats file (e.g. seatsFile(instanceRoot), populated via redeemCode want:['credits']). */
  seatsPath?: string;
  /** Ordered class seats files (e.g. from multiple --seats args); the first file with an active seat runs. */
  seatsPaths?: readonly string[];
  fetch?: (url: string, init?: RequestInit) => Promise<Response>;
  now?: () => number;
  authorize?: (engine: 'runpod' | 'meshy', signal: AbortSignal) => Promise<{ finish(costMicros: number | null, ok: boolean): Promise<void> } | undefined>;
}

type GrantJobPolicy = {
  max_image_bytes?: number;
  serverless?: { max_photo_bytes?: number };
};

function jobMaxImageBytes(jobId: string): number {
  const jobs = (computeGrantPolicy as { jobs?: Record<string, GrantJobPolicy> }).jobs ?? {};
  const spec = jobs[jobId];
  const raw = spec?.max_image_bytes ?? spec?.serverless?.max_photo_bytes;
  if (typeof raw !== 'number' || !Number.isSafeInteger(raw) || raw <= 0) {
    throw new Error(`compute-grant policy missing image size limit for ${jobId}`);
  }
  return raw;
}

function defaultMaxImageBytes(): number {
  return Math.max(...studioMcpPolicy.seat_jobs.map(job => jobMaxImageBytes(job.id)));
}

/** Picks the preferred 3D job allowed by an active seat (image-to-3d-meshy first, then image-to-3d).
 *  Returns `seat-ended` when every seat allowing a 3D job is expired, and `no-credit` otherwise. */
export function pickSeatJob(seats: readonly SeatEntry[], now: number): PickSeatJobResult {
  const active = seats.filter(seat => !seat.until || Date.parse(seat.until) > now);
  for (const candidate of studioMcpPolicy.seat_jobs) {
    if (active.some(seat => seat.jobs.includes(candidate.id))) return { ok: true, job: candidate };
  }
  const hasExpiredAllowed = seats.some(
    seat => Boolean(seat.until) && Date.parse(seat.until) <= now
      && studioMcpPolicy.seat_jobs.some(candidate => seat.jobs.includes(candidate.id)),
  );
  return { ok: false, refusal: hasExpiredAllowed ? 'seat-ended' : 'no-credit' };
}

export function normalizeSeatsPaths(options: Pick<SeatGen3dRunnerOptions, 'seatsPath' | 'seatsPaths'>): string[] {
  const raw = [
    ...(options.seatsPath ? [options.seatsPath] : []),
    ...(options.seatsPaths ?? []),
  ].filter(Boolean);
  return [...new Set(raw)];
}

// The grant client's tolerant reader treats corrupt and empty files alike. Distinguish
// them here for stdio diagnostics, without logging paths, parser errors or seat data.
function readRunnerSeats(path: string): SeatEntry[] {
  try {
    const { seats } = JSON.parse(readFileSync(path, 'utf8'));
    if (Array.isArray(seats)) {
      const valid = seats.filter(seat =>
        Array.isArray(seat?.jobs) && seat.jobs.every((job: unknown) => typeof job === 'string')
        && typeof seat.relay === 'string' && typeof seat.token === 'string'
        && (seat.until === undefined || typeof seat.until === 'string'));
      if (valid.length !== seats.length) console.warn('[studio-mcp] seat-file: invalid entry skipped');
      return valid;
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
  }
  console.warn('[studio-mcp] seat-file: skipped');
  return [];
}

/** GEN3D-SEAT-ENGINE-FALLBACK — every 3D job an active seat allows, in policy order (meshy first, then runpod), per seats file in
 *  order. The runner tries them one after another while the relay refuses before any hold (credit/budget used up). */
function seatJobCandidates(seatsPaths: readonly string[], now: number): { seatsPath: string; job: SeatJobSpec }[] {
  const out: { seatsPath: string; job: SeatJobSpec }[] = [];
  for (const seatsPath of seatsPaths) {
    const active = readRunnerSeats(seatsPath).filter(seat => !seat.until || Date.parse(seat.until) > now);
    for (const job of studioMcpPolicy.seat_jobs) {
      if (active.some(seat => seat.jobs.includes(job.id))) out.push({ seatsPath, job });
    }
  }
  return out;
}

/** A seat refusal that came before the relay held any money (budget-exhausted · seat-cap-reached · rate-limited all map to
 *  no-credit in the grant client, and a pre-hold refusal carries no request id). Only these move on to the next engine —
 *  a refusal after a hold (provider-credit-out · engine-unavailable · a request id to recover) ends the run, so nothing is paid twice. */
function isPreHoldCreditRefusal(result: { refusal: string; requestId?: string }): boolean {
  return result.refusal === 'no-credit' && !result.requestId;
}

function pickSeatFromFiles(
  seatsPaths: readonly string[],
  now: number,
): { ok: true; seatsPath: string; job: SeatJobSpec } | { ok: false; refusal: 'no-credit' | 'seat-ended' } {
  let hasExpired = false;
  for (const seatsPath of seatsPaths) {
    const picked = pickSeatJob(readRunnerSeats(seatsPath), now);
    if (picked.ok) return { ok: true, seatsPath, job: picked.job };
    if (picked.refusal === 'seat-ended') hasExpired = true;
  }
  return { ok: false, refusal: hasExpired ? 'seat-ended' : 'no-credit' };
}

/** Real Gen3dRunner backed by compute-grant's runGen3dOnSeat & recoverGen3dOnSeat (credit seat → relay → GLB file). */
export function createSeatGen3dRunner(options: SeatGen3dRunnerOptions): SeatGen3dRunner {
  const seatsPaths = normalizeSeatsPaths(options);
  return {
    async recover(input) {
      if (!requestIdPattern.test(input.requestId)) return { refused: 'not-found' };
      let refused = 'no-credit';
      for (const seatsPath of seatsPaths) {
        if (!readRunnerSeats(seatsPath).length) continue;
        const result = await recoverGen3dOnSeat({
          seatsPath,
          requestId: input.requestId,
          outDir: input.outDir,
          ...(options.fetch ? { fetch: options.fetch } : {}),
        });
        if (result.ok) return { glb_path: result.glbPath, engine: 'meshy', source: 'seat' };
        if (result.refusal === 'no-credit') continue;
        refused = result.refusal === 'pending'
          ? 'recover-pending'
          : SEAT_ENDED_CODES.has(result.refusal)
            ? 'seat-ended'
            : RECOVER_REFUSALS.has(result.refusal) || /^recover-[a-z0-9-]+$/.test(result.refusal)
              ? result.refusal
              : 'engine-unavailable';
        if (refused !== 'not-found') break;
      }
      return { refused, request_id: input.requestId };
    },
    async run(input, signal) {
      if (signal.aborted) return { refused: 'engine-unavailable' };
      if (!input.image_path) return { refused: 'bad-image' };
      let fileSize: number;
      try {
        const info = await stat(input.image_path);
        if (!info.isFile() || info.size <= 0) return { refused: 'bad-image' };
        fileSize = info.size;
      } catch {
        return { refused: 'bad-image' };
      }
      const now = (options.now ?? Date.now)();
      const picked = pickSeatFromFiles(seatsPaths, now);
      const maxBytes = picked.ok ? jobMaxImageBytes(picked.job.id) : defaultMaxImageBytes();
      if (fileSize > maxBytes) return { refused: 'bad-image' };
      if (!picked.ok) return { refused: picked.refusal };
      // the first candidate is the one picked above; later ones are tried only after a pre-hold credit refusal
      const candidates = seatJobCandidates(seatsPaths, now)
        .filter(candidate => fileSize <= jobMaxImageBytes(candidate.job.id));
      let refused: SeatGen3dRunnerResult = { refused: 'no-credit' };
      for (const candidate of candidates) {
        if (signal.aborted) return { refused: 'engine-unavailable' };
        const receipt = await options.authorize?.(candidate.job.engine, signal);
        if (options.authorize && !receipt) return { refused: 'engine-unavailable' };
        const stage = candidate.job.stages?.[input.quality];
        let result: Awaited<ReturnType<typeof runGen3dOnSeat>>;
        try { result = await runGen3dOnSeat({
          seatsPath: candidate.seatsPath,
          imagePath: input.image_path,
          job: candidate.job.id,
          outDir: input.out_dir,
          ...(stage ? { stage } : {}),
          ...(options.fetch ? { fetch: options.fetch } : {}),
          ...(options.now ? { now: options.now } : {}),
          signal,
        }); await receipt?.finish(null, result.ok); }
        catch { await receipt?.finish(null, false).catch(() => {}); return { refused: 'engine-unavailable' }; }
        if (result.ok) {
          return {
            glb_path: result.glbPath,
            engine: candidate.job.engine,
            source: 'seat',
            seconds: result.seconds,
            left: result.left,
          };
        }
        const safeId = typeof result.requestId === 'string' && requestIdPattern.test(result.requestId)
          ? result.requestId
          : undefined;
        // Keep trying pre-hold alternatives, but distinguish spent class credit from a missing seat.
        refused = { refused: result.creditExhausted ? 'seat-ended' : result.refusal, ...(safeId ? { request_id: safeId } : {}), ...(result.minutes ? { minutes: result.minutes } : {}) };
        if (!isPreHoldCreditRefusal(result)) return refused;
      }
      return refused;
    },
  };
}
