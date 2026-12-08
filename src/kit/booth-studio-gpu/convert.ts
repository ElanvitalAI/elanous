// kit/booth-studio-gpu — Booth Studio's photo-to-3D conversion (cell BOOTH-STUDIO-GPU-SOURCE).
// GPU source order (내부 문서 `BOOTH-STUDIO` §2, the same rule as resolveGpuSource): the person's own RunPod key
// (an eln secret reference, never the value) → a granted seat whose credit allows image-to-3d → the local CPU. One photo
// in, one GLB on disk out; the key never appears in any returned value or log line.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { readSeats, runOnSeat, type SeatEntry } from '../compute-grant/client.js';
import { holdMicros, loadGrantPolicy, usd } from '../compute-grant/policy.js';
import { runImageTo3d } from '../runpod-gpu/run.js';
import type { GpuPolicy } from '../runpod-gpu/contract.js';
import { cpuConvert } from './cpu.js';

export const BOOTH_STUDIO_JOB = 'image-to-3d';

export type Route = 'own-key' | 'seat' | 'cpu';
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
  readonly approval: { line: string; endpoint: string; workerImage: string; maxSeconds: number; startupSeconds: number; maxMicros: number; microsPerSecond: number };
  readonly fetch?: typeof globalThis.fetch;
  readonly now?: () => Date;
  readonly signal?: AbortSignal;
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
  /** One-line English reason when !ok. */
  readonly reason?: string;
}

/** Photo bytes → base64, the RunPod serverless input form. */
const photoInput = (photo: Buffer): string => photo.toString('base64');

/** What one paid attempt spent — failed attempts included. */
export interface Attempt { readonly source: 'own-key' | 'seat'; readonly ok: boolean; readonly costMicros: number }

async function viaOwnKey(photo: Buffer, opts: ConvertOptions, ref: string, limitMicros: number): Promise<{ ok: true; modelUrl: string; costMicros: number } | { ok: false; reason: string; costMicros: number }> {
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
      opts.record?.(event);
    },
    fetch: opts.fetch,
  });
  // A run that reserved but never returned a receipt may have spent up to its reservation — count the reservation.
  const costMicros = receiptMicros ?? reservedMicros;
  return result.ok ? { ok: true, modelUrl: result.modelUrl, costMicros } : { ok: false, reason: result.reason, costMicros };
}

async function viaSeat(photo: Buffer, seat: SeatEntry, fetchImpl: typeof globalThis.fetch): Promise<{ ok: true; modelUrl: string; costMicros: number } | { ok: false; code: string; message: string }> {
  const r = await runOnSeat(seat, BOOTH_STUDIO_JOB, { photo: photoInput(photo) }, fetchImpl);
  if (!r.ok) return { ok: false, code: r.code, message: r.message };
  const modelUrl = String((r as { output?: Record<string, unknown> }).output?.modelUrl ?? '');
  const n = Number(String((r as { cost?: string }).cost ?? '').replace(/^\$/, ''));
  return { ok: true, modelUrl, costMicros: Number.isFinite(n) && n >= 0 ? Math.round(n * 1e6) : 0 };
}

/** One uploaded photo → one 3D asset (GLB). Own key → granted seat → local CPU; one GLB out, ≤ $0.10 across ALL attempts. */
export async function convertPhotoTo3d(photo: Buffer, opts: ConvertOptions): Promise<ConvertResult> {
  const emit = (event: RouteEvent) => opts.onEvent?.(event);
  // The per-conversion ceiling is the grant policy's own hold (graphs/policies/compute-grant.yaml:
  // max_seconds 600 × max_usd_per_hour 0.6 = $0.10) — read from YAML, never a second TS copy of the number.
  // It bounds the whole conversion: every paid attempt is checked against what is left BEFORE it starts.
  const job = loadGrantPolicy().jobs[BOOTH_STUDIO_JOB];
  const budgetMicros = job ? holdMicros(job) : 0;
  const nowMs = (opts.now?.() ?? new Date()).getTime();
  const seat = readSeats(opts.seatsPath).find((s) => s.jobs.includes(BOOTH_STUDIO_JOB) && Date.parse(s.until) > nowMs);
  const fetchImpl = opts.fetch ?? fetch;
  const attempts: Attempt[] = [];
  const spent = (): number => attempts.reduce((n, a) => n + a.costMicros, 0);
  const left = (): number => Math.max(0, budgetMicros - spent());
  const done = (glb: Buffer, source: Route): ConvertResult => finish(glb, source, opts, emit, spent(), attempts);

  if (opts.ownSecretRef) {
    if (left() <= 0) {
      emit({ kind: 'fallback', from: 'own-key', reason: 'budget', detail: `no budget left (${usd(spent())} of ${usd(budgetMicros)} spent)` });
    } else {
      emit({ kind: 'source', source: 'own-key' });
      const own = await viaOwnKey(photo, opts, opts.ownSecretRef, left());
      attempts.push({ source: 'own-key', ok: own.ok, costMicros: own.costMicros });
      if (own.ok && spent() <= budgetMicros) {
        const glb = await fetchGlb(own.modelUrl, fetchImpl);
        if (glb) return done(glb, 'own-key');
        emit({ kind: 'fallback', from: 'own-key', reason: 'run-failed', detail: 'the model URL could not be fetched' });
      } else {
        const detail = own.ok ? `own-key cost ${usd(own.costMicros)} exceeds ${usd(budgetMicros)}` : own.reason;
        emit({ kind: 'fallback', from: 'own-key', reason: own.ok ? 'budget' : 'run-failed', detail });
      }
    }
  }

  if (seat) {
    // A seat run may charge up to the grant hold — it starts only when the whole hold still fits in what is left.
    if (left() < budgetMicros || budgetMicros <= 0) {
      emit({ kind: 'fallback', from: 'seat', reason: 'budget', detail: `seat hold ${usd(budgetMicros)} exceeds the ${usd(left())} left (${usd(spent())} already spent)` });
    } else {
      emit({ kind: 'source', source: 'seat' });
      const run = await viaSeat(photo, seat, fetchImpl);
      attempts.push({ source: 'seat', ok: run.ok, costMicros: run.ok ? run.costMicros : 0 });
      if (run.ok && spent() <= budgetMicros && run.modelUrl) {
        const glb = await fetchGlb(run.modelUrl, fetchImpl);
        if (glb) return done(glb, 'seat');
        emit({ kind: 'fallback', from: 'seat', reason: 'run-failed', detail: 'the model URL could not be fetched' });
      } else {
        const detail = run.ok ? `seat cost ${usd(run.costMicros)} exceeds ${usd(budgetMicros)}` : run.code;
        emit({ kind: 'fallback', from: 'seat', reason: run.ok ? 'budget' : 'run-failed', detail });
      }
    }
  } else if (!opts.ownSecretRef) {
    emit({ kind: 'fallback', from: 'seat', reason: 'no-seat', detail: 'no granted seat allows image-to-3d' });
  }

  emit({ kind: 'source', source: 'cpu' });
  return done(cpuConvert(photo), 'cpu');
}

async function fetchGlb(modelUrl: string, fetchImpl: typeof globalThis.fetch): Promise<Buffer | null> {
  try {
    const res = await fetchImpl(modelUrl, { redirect: 'error', signal: AbortSignal.timeout(30_000) });
    if (!res.ok) return null;
    const buf = Buffer.from(await res.arrayBuffer());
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
