import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import pack from '../../../graphs/policies/booth-studio-gen3d.yaml';
import { glbBytes } from '../booth-studio-gpu/convert.js';
import { resolveGpuSource, runOnSeat, type SeatEntry } from '../compute-grant/client.js';
import type { Gen3dAvailability, Gen3dEngine, Gen3dResult, Gen3dStage } from './contract.js';

export type MeshyContext = {
  seatsPath: string;
  now?: () => Date;
  meshySecretRef?: string;
  readSecret?: (ref: string) => Promise<string | null>;
};
type MeshyOptions = MeshyContext & {
  outPath(stage: Gen3dStage): string;
  fetch?: Parameters<typeof runOnSeat>[3];
};

const policy = pack.meshy;
const unitsPerMega = 1_000_000; // SI conversion for bytes and USD micros.
const millisPerSecond = 1000; // SI conversion.
export const meshyEtaSeconds = Math.min(policy.eta_s, policy.timeout_s);
export const meshyDownloadMaxBytes = pack.props.max_glb_mb * unitsPerMega;

async function source(ctx: MeshyContext) {
  // Until the direct adapter supports photos, a usable seat takes precedence.
  const seat = resolveGpuSource(policy.seat_job, { ...ctx, ownKeyPresent: false });
  if (seat.kind === 'grant') return seat;
  const ownSecretRef = ctx.meshySecretRef ?? policy.own_secret_ref;
  const ownKeyPresent = Boolean(await ctx.readSecret?.(ownSecretRef).catch(() => null));
  return resolveGpuSource(policy.seat_job, { ...ctx, ownSecretRef, ownKeyPresent });
}

function unavailable(route: Awaited<ReturnType<typeof source>>): Gen3dAvailability {
  // BYOK seam: after providers.ts supports the image job, use
  // meshyAdapter().run(imageJob, { key, input: { image }, ...runContext }).
  return route.kind === 'own-key'
    ? { ok: false, need: 'setup', line: 'status.gen3dMeshySetup' }
    : { ok: false, need: 'code', line: 'status.gen3dConnect' };
}

export async function meshyAvailability(ctx: MeshyContext): Promise<Gen3dAvailability> {
  const route = await source(ctx);
  return route.kind === 'grant' ? { ok: true, source: 'seat' } : unavailable(route);
}

async function download(modelUrl: string, seat: SeatEntry, doFetch: NonNullable<MeshyOptions['fetch']>, signal: AbortSignal) {
  const relay = new URL(seat.relay);
  const url = new URL(modelUrl);
  const [run] = url.pathname.slice(policy.relay_files_prefix.length).split('/');
  if (url.origin !== relay.origin || url.username || url.password || url.search || url.hash
    || !run || url.pathname !== policy.relay_files_prefix + run
    || !/^[a-z]+_[A-Za-z0-9]{6,32}$/.test(run)) return {}; // Source: compute-grant/files.ts run ID contract.
  const timeout = AbortSignal.timeout(pack.gen3d.download_timeout_s * millisPerSecond);
  const response = await doFetch(url.href, {
    headers: { authorization: `Bearer ${seat.token}` }, redirect: 'error',
    signal: AbortSignal.any([signal, timeout]),
  });
  if (!response.ok || !response.body || Number(response.headers.get('content-length')) > meshyDownloadMaxBytes) {
    await response.body?.cancel().catch(() => {});
    return { expired: response.status === 410 }; // Source: compute-grant/files.ts retention response.
  }
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  const reader = response.body.getReader();
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      bytes += next.value.byteLength;
      if (bytes > meshyDownloadMaxBytes) {
        await reader.cancel().catch(() => {});
        return {};
      }
      chunks.push(next.value);
    }
  } finally {
    reader.releaseLock();
  }
  const glb = Buffer.concat(chunks, bytes);
  return glbBytes(glb) && !glb.includes(seat.token) ? { glb } : {};
}

async function publish(glb: Buffer, path: string, signal: AbortSignal) {
  await mkdir(dirname(path), { recursive: true });
  const temp = await mkdtemp(join(dirname(path), '.meshy-'));
  try {
    const partial = join(temp, 'asset');
    await writeFile(partial, glb, { signal });
    signal.throwIfAborted();
    await rename(partial, path);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

export function meshyEngine(opts: MeshyOptions): Gen3dEngine<MeshyContext> {
  const doFetch = opts.fetch ?? fetch;
  return {
    id: 'meshy',
    etaSeconds: meshyEtaSeconds,
    availability: meshyAvailability,
    async generate(photo, { refHeightM }, { signal, onStage }): Promise<Gen3dResult> {
      let costMicros = 0;
      let asset: Extract<Gen3dResult, { ok: true }>;
      try {
        signal.throwIfAborted();
        if (!photo.length || photo.length > pack.gen3d.max_photo_mb * unitsPerMega
          || !Number.isFinite(refHeightM) || refHeightM <= 0) return { ok: false, reason: 'provider' };
        const route = await source(opts);
        if (route.kind === 'own-key') return { ok: false, reason: 'setup', line: 'status.gen3dMeshySetup' };
        if (route.kind !== 'grant') return { ok: false, reason: 'connect' };
        const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(policy.timeout_s * millisPerSecond)]);
        requestSignal.throwIfAborted();
        const run = await runOnSeat(route.seat, policy.seat_job, { image_b64: photo.toString('base64') },
          (url, init) => doFetch(url, { ...init, signal: requestSignal, redirect: 'error' }));
        signal.throwIfAborted();
        if (!run.ok && run.code === 'provider-credit-out') return { ok: false, reason: 'budget', line: 'status.gen3dProviderCreditOut' };
        if (!run.ok) return { ok: false, reason: ['seat-cap-reached', 'budget-exhausted'].includes(run.code) ? 'budget' : 'provider' };
        const cost = Math.round(Number(String(run.cost ?? '').replace(/^\$/, '')) * unitsPerMega);
        if (Number.isSafeInteger(cost) && cost >= 0) costMicros = cost;
        if (typeof run.output?.modelUrl !== 'string') return { ok: false, reason: 'provider', costMicros };
        const { glb, expired } = await download(run.output.modelUrl, route.seat, doFetch, signal);
        signal.throwIfAborted();
        if (!glb) return { ok: false, reason: 'provider', costMicros, ...(expired && { line: 'status.gen3dMeshyExpired' }) };
        const path = opts.outPath('quality');
        await publish(glb, path, signal);
        // The relay does not report face counts. The placement renderer measures the loaded geometry.
        asset = { ok: true, glb: path, faces: 0, source: 'seat', stage: 'quality', costMicros };
      } catch {
        return { ok: false, reason: signal.aborted ? 'cancelled' : 'provider', costMicros };
      }
      onStage?.(asset);
      return asset;
    },
  };
}
