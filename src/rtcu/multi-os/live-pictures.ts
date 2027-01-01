// WINMAC-LIVE-TWO-SCREENS — the in-memory, run-scoped picture relay.
// Pictures are deliberately never written to disk. The owner id is supplied by the
// trusted session boundary, not by the browser request body.
import { parse as parseYaml } from 'yaml';
import computerUsePolicy from '../../../graphs/policies/computer-use.yaml';

export const LIVE_PICTURES_PATH = '/v1/rtcu/live-pictures';

export type LivePicturesPolicy = {
  readonly freshnessMaxAgeMs: number;
};

export function parseLivePicturesPolicy(doc: unknown): LivePicturesPolicy {
  const parsed = typeof doc === 'string' ? parseYaml(doc) : doc;
  const section = parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>).live_pictures : undefined;
  if (!section || typeof section !== 'object') {
    throw new Error('computer-use.yaml live_pictures missing');
  }
  const maxAgeMs = (section as Record<string, unknown>).freshness_max_age_ms;
  if (typeof maxAgeMs !== 'number' || !Number.isSafeInteger(maxAgeMs) || maxAgeMs <= 0) {
    throw new Error('computer-use.yaml live_pictures.freshness_max_age_ms must be a positive integer');
  }
  return { freshnessMaxAgeMs: maxAgeMs };
}

export const livePicturesPolicy: LivePicturesPolicy = parseLivePicturesPolicy(computerUsePolicy);

export type LiveComputer = 'windows' | 'mac';
export type LivePicture = {
  readonly computer: LiveComputer;
  readonly picture: string;
  readonly step: string;
  readonly capturedAt: number;
};
export type LiveComputerView = LivePicture & {
  readonly ageMs: number;
  readonly old: boolean;
  readonly live: boolean;
};
export type LivePicturesView = {
  readonly runId: string;
  readonly stopped: boolean;
  readonly computers: Readonly<Record<LiveComputer, LiveComputerView | null>>;
};

type Run = { ownerId: string; stopped: boolean; pictures: Partial<Record<LiveComputer, LivePicture>> };

/** A process-local store: one latest frame per computer, and no frame on disk. */
export class LivePictures {
  private readonly runs = new Map<string, Run>();
  private readonly freshnessMaxAgeMs: number;

  constructor(policy: LivePicturesPolicy = livePicturesPolicy) {
    if (!Number.isSafeInteger(policy.freshnessMaxAgeMs) || policy.freshnessMaxAgeMs <= 0) {
      throw new Error('LivePictures freshnessMaxAgeMs must be a positive integer.');
    }
    this.freshnessMaxAgeMs = policy.freshnessMaxAgeMs;
  }

  begin(runId: string, ownerId: string): void {
    this.requireText(runId, 'run id');
    this.requireText(ownerId, 'owner id');
    this.runs.set(runId, { ownerId, stopped: false, pictures: {} });
  }

  publish(input: Omit<LivePicture, 'capturedAt'> & { capturedAt?: number; ownerId: string; runId: string }): void {
    const run = this.authorized(input.runId, input.ownerId);
    if (run.stopped) return;
    this.requireText(input.picture, 'picture');
    this.requireText(input.step, 'step');
    const capturedAt = input.capturedAt ?? Date.now();
    if (!Number.isFinite(capturedAt)) throw new Error('Picture time must be finite.');
    run.pictures[input.computer] = { computer: input.computer, picture: input.picture, step: input.step, capturedAt };
  }

  read(runId: string, ownerId: string, now = Date.now()): LivePicturesView | null {
    const run = this.runs.get(runId);
    if (!run || run.ownerId !== ownerId) return null;
    const computers = {} as Record<LiveComputer, LiveComputerView | null>;
    for (const computer of ['windows', 'mac'] as const) {
      const picture = run.pictures[computer];
      if (!picture) { computers[computer] = null; continue; }
      const ageMs = Math.max(0, now - picture.capturedAt);
      const old = ageMs > this.freshnessMaxAgeMs;
      computers[computer] = { ...picture, ageMs, old, live: !old };
    }
    return { runId, stopped: run.stopped, computers };
  }

  stop(runId: string, ownerId: string): boolean {
    const run = this.runs.get(runId);
    if (!run || run.ownerId !== ownerId) return false;
    run.stopped = true;
    return true;
  }

  /** Test and supervisor cleanup; it cannot be used to retrieve a frame. */
  forget(runId: string, ownerId: string): boolean {
    const run = this.runs.get(runId);
    if (!run || run.ownerId !== ownerId) return false;
    return this.runs.delete(runId);
  }

  private authorized(runId: string, ownerId: string): Run {
    const run = this.runs.get(runId);
    if (!run || run.ownerId !== ownerId) throw new Error('Run picture is not available to this person.');
    return run;
  }

  private requireText(value: string, name: string): void {
    if (typeof value !== 'string' || !value.trim()) throw new Error(`Missing ${name}.`);
  }
}

export type LivePicturesRouteDeps = {
  readonly store?: LivePictures;
  /** Resolve the already-authenticated person. Never trust an owner id from query/body. */
  readonly owner: (request: Request) => string | null | Promise<string | null>;
  readonly now?: () => number;
};

/** HTTP adapter for the one live-run address. A missing/foreign run is intentionally indistinguishable. */
export async function handleLivePictures(request: Request, deps: LivePicturesRouteDeps): Promise<Response> {
  const ownerId = await deps.owner(request);
  if (!ownerId) return new Response('Unauthorized', { status: 401 });
  const store = deps.store ?? livePictures;
  const url = new URL(request.url);
  if (request.method === 'GET') {
    const runId = url.searchParams.get('runId')?.trim() ?? '';
    const view = runId ? store.read(runId, ownerId, deps.now?.() ?? Date.now()) : null;
    return view ? Response.json(view) : new Response('Not found', { status: 404 });
  }
  if (request.method === 'POST') {
    let body: unknown;
    try { body = await request.json(); } catch { return new Response('Bad request', { status: 400 }); }
    const record = body && typeof body === 'object' ? body as Record<string, unknown> : {};
    if (record.action !== 'stop' || typeof record.runId !== 'string' || !store.stop(record.runId, ownerId)) {
      return new Response('Not found', { status: 404 });
    }
    return Response.json({ ok: true });
  }
  return new Response('Method not allowed', { status: 405, headers: { allow: 'GET, POST' } });
}

export const livePictures = new LivePictures();
