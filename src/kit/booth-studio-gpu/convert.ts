import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { runInLine, seatFetch, type LineOptions, type SeatEntry } from '../compute-grant/client.js';
import { holdMicros, parseGrantPolicy, usd } from '../compute-grant/policy.js';
import grantPack from '../../../graphs/policies/compute-grant.yaml';
import { runImageTo3d, type WorkerInput } from '../runpod-gpu/run.js';
import type { GpuPolicy } from '../runpod-gpu/contract.js';
import { resolve } from '../atelier-gen3d/registry.js';
import type { Gen3dFailure, Gen3dStage } from '../atelier-gen3d/contract.js';
import gen3dPack from '../../../graphs/policies/booth-studio-gen3d.yaml';

export const BOOTH_STUDIO_JOB = 'image-to-3d';

export type Route = 'own-key' | 'seat';
export type RouteEvent =
  | { kind: 'source'; source: Route }
  | { kind: 'fallback'; from: 'own-key' | 'seat'; reason: 'run-failed' | 'no-seat' | 'budget'; detail?: string }
  | { kind: 'converted'; source: Route; path: string; costMicros: number };

export interface ConvertOptions {
  /** Where the GLB is written. */
  readonly outPath: string;
  /** The person's own RunPod key as an eln secret reference (RUNPOD_API_KEY). Present ⇒ tried first. */
  readonly ownSecretRef?: string;
  /** Reads the secret a reference points at — the value stays inside this module. */
  readonly readSecret?: (ref: string) => Promise<string | null>;
  /** Where the seats file lives (client.ts seatsFile). */
  readonly seatsPath: string;
  /** The kit GPU policy (mcpUrl, serverlessUrl, secretRef …). */
  readonly policy: GpuPolicy;
  /** Budget approval row for the own-key serverless route. */
  readonly approval?: { line: string; endpoint: string; workerImage: string; maxSeconds: number; startupSeconds: number; maxMicros: number; microsPerSecond: number };
  readonly worker?: WorkerInput;
  readonly limitMicros?: number;
  readonly allowSeat?: boolean;
  readonly seatStage?: Gen3dStage;
  /** The selected seat's relay owns admission and accounting for this conversion. */
  readonly relaySeat?: SeatEntry;
  readonly fetch?: typeof globalThis.fetch;
  readonly now?: () => Date;
  readonly signal?: AbortSignal;
  /** One request to the seat's relay may take this long · the time in its line is not counted. */
  readonly seatRequestLimit?: () => AbortSignal;
  readonly onWait?: LineOptions['onPlace'];
  readonly sleep?: LineOptions['sleep'];
  /** Records GpuEvent rows for the own-key route (same shape as the CLI ledger). */
  readonly record?: (event: unknown) => void;
  /** How source/fallback decisions are reported (English, one line each). */
  readonly onEvent?: (event: RouteEvent) => void;
}

export interface ConvertResult {
  readonly ok: boolean;
  /** Path of the written GLB when ok. */
  readonly path?: string;
  readonly source: Route;
  /** Total spend of this conversion in micro-USD — every paid attempt, failed ones included. */
  readonly costMicros: number;
  /** Each paid attempt and what it spent, in order. */
  readonly attempts: readonly Attempt[];
  readonly cold?: boolean;
  /** the relay's number of the seat run that made it */
  readonly run?: string;
  readonly seatLimits?: SeatRunLimits;
  /** One-line English reason when !ok. */
  readonly reason?: Gen3dFailure;
}

/** Photo bytes → base64, the RunPod serverless input form. */
const photoInput = (photo: Buffer): string => photo.toString('base64');

/** What one paid attempt spent — failed attempts included. */
export interface Attempt { readonly source: 'own-key' | 'seat'; readonly ok: boolean; readonly costMicros: number }

async function viaOwnKey(photo: Buffer, opts: ConvertOptions, ref: string, limitMicros: number): Promise<{ ok: true; glb: Buffer; cold?: boolean; costMicros: number } | { ok: false; reason: string; costMicros: number }> {
  if (!opts.approval?.endpoint) return { ok: false, reason: 'setup', costMicros: 0 };
  let key: string | null = null;
  // The key named by THIS call's own reference — never the kit policy's default secretRef.
  try { key = (await opts.readSecret?.(ref)) ?? null; } catch { key = null; }
  if (!key) return { ok: false, reason: 'secret', costMicros: 0 };
  let receiptMicros: number | null = null;
  let reservedMicros = 0;
  // The approval ceiling is the budget still left (runImageTo3d refuses before any spend when its worst case is above it).
  const result = await runImageTo3d(opts.policy, { ...opts.approval, maxMicros: Math.min(opts.approval.maxMicros, limitMicros) }, photoInput(photo), {
    signal: opts.signal ?? new AbortController().signal,
    readSecret: async () => key,
    reserve: () => true,
    record: (event) => {
      const e = event as { kind?: string; estimatedMicros?: number; limitMicros?: number };
      if (e.kind === 'receipt' && typeof e.estimatedMicros === 'number') receiptMicros = e.estimatedMicros;
      if (e.kind === 'guardian-reserved' && typeof e.limitMicros === 'number') reservedMicros = e.limitMicros;
      if (!JSON.stringify(event).includes(key!)) opts.record?.(event);
    },
    fetch: opts.fetch,
  }, opts.worker);
  // A run that reserved but never returned a receipt may have spent up to its reservation — count the reservation.
  const costMicros = receiptMicros ?? reservedMicros;
  if (!result.ok) return { ok: false, reason: result.reason, costMicros };
  if (costMicros > limitMicros) return { ok: false, reason: 'budget', costMicros };
  const glb = result.glb ?? await fetchGlb(result.modelUrl!, opts.fetch ?? fetch, opts.signal);
  if (!glb || glb.includes(key)) return { ok: false, reason: 'provider', costMicros };
  return { ok: true, glb, cold: result.glb ? result.cold : undefined, costMicros };
}

export interface SeatRunLimits {
  badge?: { holds?: Record<string, unknown>; leftMicros?: number; max_seconds?: unknown };
  max_seconds?: unknown;
}

async function viaSeat(photo: Buffer, seat: SeatEntry, stage: Gen3dStage | undefined, fetchImpl: typeof globalThis.fetch, line: LineOptions): Promise<
  ({ ok: true; modelUrl: string; costMicros: number; run?: string } & SeatRunLimits) | { ok: false; code: string }
> {
  const r = await runInLine(seat, BOOTH_STUDIO_JOB, { image_b64: photoInput(photo), ...(stage ? { model: stage } : {}) }, fetchImpl, line);
  if (!r) return { ok: false, code: 'run-failed' };
  if (!r.ok) return { ok: false, code: r.code };
  const receipt = r as SeatRunLimits & { output?: Record<string, unknown>; cost?: string };
  const modelUrl = String(receipt.output?.modelUrl ?? '');
  const n = Number(String(receipt.cost ?? '').replace(/^\$/, ''));
  return { ok: true, modelUrl, run: r.run, costMicros: Number.isFinite(n) && n >= 0 ? Math.round(n * 1e6) : 0,
    badge: receipt.badge, max_seconds: receipt.max_seconds };
}

/** One uploaded photo → one 3D asset (GLB). Own key → granted seat, within the conversion budget. */
export async function convertPhotoTo3d(photo: Buffer, opts: ConvertOptions): Promise<ConvertResult> {
  const emit = (event: RouteEvent) => opts.onEvent?.(event);
  // The desktop bundles the relay job and its file policy, without loading unrelated class routes.
  const grant = parseGrantPolicy({ files: grantPack.files, jobs: { [BOOTH_STUDIO_JOB]: grantPack.jobs[BOOTH_STUDIO_JOB] } });
  const job = grant.jobs[BOOTH_STUDIO_JOB];
  const seatHold = job ? holdMicros(job) : 0; // Source: no seat job means no reservation
  const budgetMicros = Math.min(seatHold, opts.limitMicros ?? seatHold);
  const ownBudgetMicros = gen3dPack.gen3d.max_conversion_micros;
  // Resolve the seat independently so a failed own-key attempt can fall through.
  const candidate = opts.relaySeat || opts.allowSeat === false ? null : resolve('gen3d', { ownKeyPresent: false, seatsPath: opts.seatsPath, now: opts.now });
  const seat = opts.relaySeat ?? (candidate?.kind === 'grant' ? candidate.seat : undefined);
  let reason: Gen3dFailure = opts.ownSecretRef && !opts.approval ? 'setup' : 'connect';
  const fetchImpl = opts.fetch ?? fetch;
  const attempts: Attempt[] = [];
  let seatLimits: SeatRunLimits | undefined;
  const spent = (): number => attempts.reduce((n, a) => n + a.costMicros, 0);
  const left = (): number => Math.max(0, budgetMicros - spent());
  const done = (glb: Buffer, source: Route): ConvertResult => finish(glb, source, opts, emit, spent(), attempts);

  if (opts.signal?.aborted) return { ok: false, source: seat ? 'seat' : 'own-key', costMicros: 0, attempts, reason: 'cancelled' };

  if (opts.ownSecretRef && opts.approval) {
    if (left() <= 0) {
      reason = 'budget';
      emit({ kind: 'fallback', from: 'own-key', reason: 'budget', detail: `no budget left (${usd(spent())} of ${usd(budgetMicros)} spent)` });
    } else {
      emit({ kind: 'source', source: 'own-key' });
      const own = await viaOwnKey(photo, opts, opts.ownSecretRef, Math.min(left(), ownBudgetMicros));
      attempts.push({ source: 'own-key', ok: own.ok, costMicros: own.costMicros });
      if (own.ok && spent() <= budgetMicros && !opts.signal?.aborted) {
        return { ...done(own.glb, 'own-key'), cold: own.cold };
      } else {
        reason = own.ok || own.reason === 'budget' ? 'budget' : own.reason === 'secret' ? 'connect' : 'provider';
        const detail = own.ok ? `own-key cost ${usd(own.costMicros)} exceeds ${usd(budgetMicros)}` : own.reason;
        emit({ kind: 'fallback', from: 'own-key', reason: own.ok ? 'budget' : 'run-failed', detail });
      }
    }
  }

  if (seat && !opts.signal?.aborted) {
    // A seat run may charge up to the grant hold — it starts only when the whole hold still fits in what is left.
    if (!opts.relaySeat && (left() < seatHold || seatHold <= 0)) { // Source: seat dispatch requires a positive reservation
      reason = 'budget';
      emit({ kind: 'fallback', from: 'seat', reason: 'budget', detail: `seat hold ${usd(budgetMicros)} exceeds the ${usd(left())} left (${usd(spent())} already spent)` });
    } else {
      emit({ kind: 'source', source: 'seat' });
      const run = await viaSeat(photo, seat, opts.seatStage, ((url, init) => (opts.fetch ?? seatFetch)(String(url), {
        ...init, redirect: 'error', signal: AbortSignal.any([opts.signal, opts.seatRequestLimit?.()].filter((s) => s !== undefined)),
      })) as typeof fetch, { signal: opts.signal, onPlace: opts.onWait, sleep: opts.sleep });
      const refused = !run.ok && (run.code === 'budget-exhausted' || run.code === 'seat-cap-reached');
      if (run.ok) seatLimits = { badge: run.badge, max_seconds: run.max_seconds };
      attempts.push({ source: 'seat', ok: run.ok,
        costMicros: run.ok ? run.costMicros : opts.worker && !opts.relaySeat && !refused ? seatHold : 0 });
      const withinBudget = opts.relaySeat || spent() <= budgetMicros;
      if (run.ok && withinBudget && run.modelUrl) {
        const glb = await fetchRelayGlb(run.modelUrl, seat, fetchImpl, opts.signal);
        if (glb && !opts.signal?.aborted) return { ...done(glb, 'seat'), seatLimits, run: run.run };
        reason = 'provider';
        emit({ kind: 'fallback', from: 'seat', reason: 'run-failed', detail: 'the model URL could not be fetched' });
      } else {
        reason = (run.ok ? !withinBudget : refused)
          ? 'budget' : 'provider';
        const detail = reason;
        emit({ kind: 'fallback', from: 'seat', reason: reason === 'budget' ? 'budget' : 'run-failed', detail });
      }
    }
  } else if (!opts.ownSecretRef) {
    emit({ kind: 'fallback', from: 'seat', reason: 'no-seat', detail: 'no granted seat allows image-to-3d' });
  }

  return { ok: false, source: seat || !opts.ownSecretRef ? 'seat' : 'own-key', costMicros: spent(), attempts,
    reason: opts.signal?.aborted ? 'cancelled' : reason, seatLimits };
}

async function fetchRelayGlb(modelUrl: string, seat: SeatEntry, fetchImpl: typeof fetch, signal?: AbortSignal) {
  try {
    const url = new URL(modelUrl);
    if (url.origin !== new URL(seat.relay).origin || url.username || url.password || url.search || url.hash
      || !/^\/v1\/grant\/files\/[A-Za-z0-9_]{1,64}$/.test(url.pathname)) return null; // Source: compute-grant relay file route
    const glb = await fetchGlb(url.href, fetchImpl, signal, { authorization: `Bearer ${seat.token}` });
    return glb?.includes(seat.token) ? null : glb;
  } catch { return null; }
}

async function fetchGlb(modelUrl: string, fetchImpl: typeof globalThis.fetch, signal?: AbortSignal, headers?: HeadersInit): Promise<Buffer | null> {
  try {
    const timeout = AbortSignal.timeout(gen3dPack.gen3d.download_timeout_s * 1000); // Source: SI seconds-to-milliseconds conversion
    const res = await fetchImpl(modelUrl, { headers, redirect: 'error', signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
    const maxBytes = gen3dPack.props.max_glb_mb * 1_000_000; // Source: SI decimal megabyte-to-byte conversion
    if (!res.ok || !res.body || Number(res.headers.get('content-length')) > maxBytes) return null;
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
    const buf = Buffer.concat(chunks, size);
    return glbBytes(buf) ? buf : null;
  } catch { return null; }
}

/** GLB magic + length check — a 3D asset, not an error page. Header fields are little-endian (glTF §5.2). */
export function glbBytes(buf: Buffer): boolean {
  return buf.length >= 20 && buf.readUInt32LE(0) === 0x46546c67 && buf.readUInt32LE(8) === buf.length;
}

function finish(glb: Buffer, source: Route, opts: ConvertOptions, emit: (e: RouteEvent) => void, costMicros: number, attempts: readonly Attempt[]): ConvertResult {
  mkdirSync(dirname(opts.outPath), { recursive: true });
  writeFileSync(opts.outPath, glb);
  emit({ kind: 'converted', source, path: opts.outPath, costMicros });
  return { ok: true, path: opts.outPath, source, costMicros, attempts: [...attempts] };
}
