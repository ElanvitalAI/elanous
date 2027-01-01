import { readFile, rm } from 'node:fs/promises';
import pack from '../../../graphs/policies/booth-studio-gen3d.yaml';
import { BOOTH_STUDIO_JOB, convertPhotoTo3d, glbBytes, type ConvertOptions, type SeatRunLimits } from '../booth-studio-gpu/convert.js';
import type { Gen3dAvailability, Gen3dEngine, Gen3dResult, Gen3dStage } from './contract.js';
import { runTaken } from '../compute-grant/client.js';
import { resolve } from './registry.js';

export type RunPodContext = Pick<ConvertOptions, 'ownSecretRef' | 'readSecret' | 'approval' | 'seatsPath' | 'now'>;
type RunPodOptions = Omit<ConvertOptions, 'outPath' | 'signal' | 'worker' | 'allowSeat' | 'seatStage' | 'relaySeat'> & {
  outPath(stage: Gen3dStage): string;
  timeoutSignal?: (ms: number) => AbortSignal;
};

function commercialApproval(approval: RunPodContext['approval']) {
  return approval?.endpoint && approval.workerImage?.endsWith(`:${pack.runpod.commercial_worker_tag}`) ? approval : undefined;
}

export async function runpodAvailability(ctx: RunPodContext): Promise<Gen3dAvailability> {
  const keyPresent = ctx.ownSecretRef
    ? Boolean((await ctx.readSecret?.(ctx.ownSecretRef).catch(() => null))?.trim())
    : false;
  const route = resolve('gen3d', { ...ctx, ownKeyPresent: keyPresent && !!commercialApproval(ctx.approval) });
  if (route.kind === 'own-key') return { ok: true, source: 'own-key' };
  if (route.kind === 'grant') return { ok: true, source: 'seat' };
  return { ok: false, need: keyPresent ? 'setup' : 'code', line: keyPresent ? 'status.gen3dSetup' : 'status.gen3dConnect' };
}

function positiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function jobSeconds(value: unknown): number | undefined {
  return positiveInteger(value) ? value : undefined;
}

function timeoutMs(maxSeconds: number): number {
  return Math.min(2 ** 31 - 1, (maxSeconds + pack.gen3d.timeout_margin_s) * 1000); // Source: Node timer maximum, SI seconds-to-milliseconds
}

export function runpodEngine(opts: RunPodOptions): Gen3dEngine<RunPodContext> {
  return {
    id: 'runpod',
    availability: runpodAvailability,
    async generate(photo, { refHeightM }, { signal, onStage, onPreviewFailed, onWait }) {
      let spent = 0;
      try {
        if (signal.aborted) return { ok: false, reason: 'cancelled' };
        if (!Number.isFinite(refHeightM) || refHeightM <= 0) return { ok: false, reason: 'provider' };
        const available = await runpodAvailability(opts);
        if (!available.ok) return { ok: false, reason: available.need === 'setup' ? 'setup' : 'connect' };
        const ceiling = pack.gen3d.max_conversion_micros;
        const budget = Math.min(opts.limitMicros ?? ceiling, ceiling);
        const approval = commercialApproval(opts.approval);
        const route = available.source === 'seat' ? resolve('gen3d', { ...opts, ownKeyPresent: false }) : null;
        const relaySeat = route?.kind === 'grant' ? route.seat : undefined;
        if (available.source === 'seat' && !relaySeat) return { ok: false, reason: 'connect' };
        let limits: SeatRunLimits | undefined = relaySeat as (SeatRunLimits | undefined);
        const stage = async (tier: Gen3dStage): Promise<Gen3dResult> => {
          if (signal.aborted) return { ok: false, reason: 'cancelled', costMicros: spent };
          const hold = limits?.badge?.holds?.[BOOTH_STUDIO_JOB];
          const left = limits?.badge?.leftMicros;
          if (relaySeat ? positiveInteger(hold) && typeof left === 'number' && Number.isSafeInteger(left) && left >= 0 && left < hold : spent >= budget) {
            return { ok: false, reason: 'budget', costMicros: spent };
          }
          const policy = pack.gen3d[tier];
          const jobMax = jobSeconds(limits?.max_seconds) ?? jobSeconds(limits?.badge?.max_seconds) ?? pack.gen3d.job_max_seconds;
          const limit = () => (opts.timeoutSignal ?? (ms => AbortSignal.timeout(ms)))(timeoutMs(jobMax));
          const deadline = relaySeat ? undefined : limit();
          const result = await convertPhotoTo3d(photo, {
            ...opts, outPath: opts.outPath(tier), signal: deadline ? AbortSignal.any([signal, deadline]) : signal,
            seatRequestLimit: limit, onWait,
            limitMicros: relaySeat ? undefined : budget - spent,
            ownSecretRef: available.source === 'own-key' ? opts.ownSecretRef : undefined,
            approval: approval && { ...approval, maxSeconds: Math.min(approval.maxSeconds, jobMax) },
            allowSeat: !!relaySeat || tier === 'quality',
            relaySeat,
            seatStage: tier,
            worker: { model: policy.model as 'triposr' | 'trellis2', texture_size: pack.gen3d.texture_size,
              decimation: pack.gen3d.decimation, seed: pack.gen3d.seed },
          });
          // Only reuse the balance returned by this run. A failed run can still consume credit.
          const receipt = result.seatLimits;
          limits = {
            max_seconds: jobSeconds(receipt?.max_seconds) ?? jobSeconds(receipt?.badge?.max_seconds)
              ?? jobSeconds(limits?.max_seconds) ?? jobSeconds(limits?.badge?.max_seconds),
            badge: { holds: receipt?.badge?.holds ?? limits?.badge?.holds, leftMicros: receipt?.badge?.leftMicros },
          };
          spent += result.costMicros;
          if (signal.aborted || deadline?.aborted) return { ok: false, reason: signal.aborted ? 'cancelled' : 'provider', costMicros: spent };
          if (!result.ok || !result.path) return { ok: false, reason: result.reason ?? 'provider', costMicros: spent };
          const faces = await readFile(result.path).then(faceCount).catch(() => null);
          if (faces === null) {
            await rm(result.path, { force: true });
            return { ok: false, reason: 'provider', costMicros: spent };
          }
          const asset = { ok: true as const, glb: result.path, faces, source: result.source, stage: tier, costMicros: spent, cold: result.cold,
            taken: relaySeat && result.run ? () => runTaken(relaySeat, result.run!, opts.fetch) : undefined };
          onStage?.(asset);
          return asset;
        };
        const preview = await stage('preview');
        if (!preview.ok) {
          onPreviewFailed?.();
          if (relaySeat && preview.reason === 'budget') return preview;
        }
        return await stage('quality');
      } catch {
        return { ok: false, reason: signal.aborted ? 'cancelled' : 'provider', costMicros: spent };
      }
    },
  };
}

/** Count glTF triangle primitives from the JSON chunk. */
function faceCount(glb: Buffer): number | null {
  if (!glbBytes(glb) || glb.readUInt32LE(4) !== 2 || glb.readUInt32LE(16) !== 0x4e4f534a) return null; // Source: glTF 2.0 GLB container layout
  const end = 20 + glb.readUInt32LE(12); // Source: glTF 2.0 GLB container layout
  if (end > glb.length) return null;
  const doc = JSON.parse(glb.toString('utf8', 20, end)) as { // Source: glTF 2.0 GLB JSON chunk offset
    meshes?: { primitives: { mode?: number; indices?: number; attributes: { POSITION?: number } }[] }[];
    accessors?: { count: number }[];
  };
  let faces = 0;
  for (const mesh of doc.meshes ?? []) {
    for (const primitive of mesh.primitives) {
      const accessor = primitive.indices ?? primitive.attributes.POSITION;
      if (accessor === undefined) continue;
      const count = doc.accessors?.[accessor]?.count ?? 0;
      if (!Number.isSafeInteger(count) || count < 0) return null;
      if (primitive.mode === undefined || primitive.mode === 4) faces += Math.floor(count / 3); // Source: glTF TRIANGLES mode
      if (primitive.mode === 5 || primitive.mode === 6) faces += Math.max(0, count - 2); // Source: glTF TRIANGLE_STRIP and TRIANGLE_FAN modes
    }
  }
  return faces > 0 ? faces : null;
}
