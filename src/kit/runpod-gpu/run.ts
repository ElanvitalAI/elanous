import { gunzipSync } from 'node:zlib';
import { setTimeout as sleep } from 'node:timers/promises';
import boothPolicy from '../../../graphs/policies/booth-studio-gen3d.yaml';
import { McpClient } from '../../mcp/client.js';
import type { GpuApproval, GpuDependencies, GpuEvent, GpuPolicy } from './contract.js';

type Failure = Extract<GpuEvent, { kind: 'failed' }>['reason'];
type Asset = { modelUrl: string; glb?: never } | { glb: Buffer; modelUrl?: never; cold: boolean };
type JobResult = ({ ok: true } & Asset) | { ok: false; reason: Failure };
type Fields = Record<string, unknown>;
const fields = (value: unknown): Fields => (value && typeof value === 'object' ? value : {}) as Fields;
const id = (value: unknown): value is string => typeof value === 'string' && /^[\w-]{1,128}$/.test(value);
const positive = (value: number) => Number.isSafeInteger(value) && value > 0;
const terminal = (status: unknown) => ['COMPLETED', 'FAILED', 'CANCELLED', 'TIMED_OUT'].includes(String(status));

export type WorkerInput = {
  model: 'triposr' | 'trellis2';
  texture_size: number;
  decimation: number;
  seed: number;
};

export function readInlineGlb(encoded: unknown, limit: number): Buffer | null {
  if (typeof encoded !== 'string' || encoded.length > boothPolicy.gen3d.max_encoded_glb_mb * 1_000_000 // Source: SI decimal megabyte-to-byte conversion
    || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded) || encoded.length % 4 !== 0) return null; // Source: RFC-4648 padded Base64 uses four-character blocks
  try {
    const bytes = gunzipSync(Buffer.from(encoded, 'base64'), { maxOutputLength: limit });
    return bytes.length >= 20 && bytes.readUInt32LE(0) === 0x46546c67 // Source: glTF 2.0 GLB container layout
      && bytes.readUInt32LE(4) === 2 && bytes.readUInt32LE(8) === bytes.length ? bytes : null; // Source: glTF 2.0 GLB container layout
  } catch { return null; }
}

export async function runImageTo3d(policy: GpuPolicy, approval: GpuApproval, image: string, deps: GpuDependencies, worker?: WorkerInput): Promise<JobResult> {
  const { record, signal } = deps;
  const fail = (reason: Failure): JobResult => {
    record({ kind: 'failed', reason });
    return { ok: false, reason };
  };
  const now = deps.now ?? Date.now;
  const wait = deps.wait ?? sleep;
  const send = deps.fetch ?? fetch;
  const { line, endpoint, maxSeconds, startupSeconds, maxMicros, microsPerSecond } = approval;
  if (!id(line) || !id(endpoint) || !positive(maxSeconds) || !positive(maxMicros) || !positive(microsPerSecond)
    || !positive(policy.idleSeconds) || !positive(policy.pollMs) || !positive(policy.requestMs)
    || !positive(startupSeconds) || maxSeconds < 10 || (maxSeconds + startupSeconds + policy.idleSeconds) * microsPerSecond > maxMicros) return fail('budget');

  let key: string | null;
  try { key = await deps.readSecret(policy.secretRef); } catch { key = null; }
  if (!key) return fail('secret');

  const mcp = new McpClient({
    id: 'runpod', url: policy.mcpUrl, resolveBearerToken: async () => key,
    fetch: (url, init) => send(url, { ...init, redirect: 'error' }), httpTimeoutMs: policy.requestMs, reconnectBackoffMs: [],
  });
  const api = async (path: string, body?: Fields): Promise<Fields> => {
    const response = await send(new URL(endpoint + '/' + path, policy.serverlessUrl), {
      method: body ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(policy.requestMs),
      headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!response.ok) throw new Error('Serverless request failed');
    return fields(await response.json());
  };
  const workersDrained = async () => {
    const until = now() + policy.idleSeconds * 1000 + policy.requestMs;
    do {
      const health = await api('health');
      const workers = fields(health.workers);
      const jobs = fields((health).jobs);
      if (workers.idle === 0 && workers.running === 0 && Object.values(workers).every(v => v === 0)
        && jobs.inProgress === 0 && jobs.inQueue === 0) {
        record({ kind: 'workers-drained', workers: 0 });
        return true;
      }
      await wait(policy.pollMs);
    } while (now() < until);
    return false;
  };
  const stop = async (reason: 'requested' | 'deadline' | 'failure', job?: string): Promise<JobResult> => {
    record({ kind: 'guardian-stop', reason, ...(job ? { job } : {}) });
    try {
      if (job) {
        await api('cancel/' + job, {});
        const until = now() + policy.requestMs;
        while (!terminal((await api('status/' + job)).status)) {
          if (now() >= until) return fail('unconfirmed');
          await wait(policy.pollMs);
        }
      } else if (reason === 'failure') {
        // A lost submit response leaves no job ID. Keep the reservation and let provider TTL expire the job.
        return fail('unconfirmed');
      }
      return fail(await workersDrained() ? (reason === 'failure' ? 'provider' : 'stopped') : 'unconfirmed');
    } catch { return fail('unconfirmed'); }
  };

  try {
    await mcp.start();
    const readTool = async (name: string, args: Fields) => {
      const proof = await mcp.callTool(name, args);
      if (proof.isError) throw new Error('MCP tool failed');
      const text = proof.content?.find(item => item.type === 'text')?.text;
      return fields(proof.structuredContent ?? (text ? JSON.parse(text) : null));
    };
    const remote = await readTool('get-endpoint', { id: endpoint });
    const workers = fields(remote.workers);
    const gpu = fields(remote.gpu);
    const excluded = gpu.excludedTypes ?? [];
    const { gpus } = await readTool('list-gpu-types', {});
    const eligible = Array.isArray(gpus) && Array.isArray(excluded)
      ? gpus.map(fields).filter(type => type.pool === policy.gpuPool && !excluded.includes(type.id)) : [];
    const hourly = fields(eligible[0]?.price).serverless;
    if (remote.id !== endpoint || remote.type !== 'QUEUE' || remote.flashboot !== 'OFF'
      || workers.min !== 0 || workers.max !== 1 || workers.idleTimeout !== policy.idleSeconds
      || typeof workers.initTimeout !== 'number' || workers.initTimeout > startupSeconds
      || gpu.count !== 1 || JSON.stringify(gpu.pools) !== JSON.stringify([policy.gpuPool])
      || eligible.length !== 1 || eligible[0]?.id !== policy.gpuType
      || typeof hourly !== 'number' || hourly <= 0 || Math.ceil(hourly * 1_000_000 / 3600) > microsPerSecond
      || !approval.workerImage || remote.image !== approval.workerImage) return fail('endpoint');
    record({ kind: 'external-mcp', source: 'runpod/runpod-mcp', vendored: false });
  } catch {
    return fail('endpoint');
  } finally {
    await mcp.dispose();
  }

  if (signal.aborted) return stop('requested');
  if (!await workersDrained().catch(() => false)) return fail('endpoint');
  if (signal.aborted) return stop('requested');
  if (!deps.reserve(line)) return fail('budget');
  record({ kind: 'guardian-reserved', line, limitMicros: maxMicros });
  const deadline = now() + maxSeconds * 1000;
  let job: string | undefined;
  try {
    const submitted = await api('run', {
      input: worker ? { image_b64: image, ...worker } : { image_base64: image }, policy: { executionTimeout: maxSeconds * 1000, ttl: maxSeconds * 1000 }, // Source: SI seconds-to-milliseconds conversion
    });
    if (!id(submitted.id) || submitted.id.includes(key)) return stop('failure');
    job = submitted.id;
    record({ kind: 'submitted', job });
    for (;;) {
      if (signal.aborted || now() >= deadline) return stop(signal.aborted ? 'requested' : 'deadline', job);
      const status = await api('status/' + job);
      if (status.status === 'COMPLETED') {
        if (signal.aborted) return stop('requested', job);
        const { modelUrl, glb_gz_b64, cold } = fields(status.output);
        const ms = status.executionTime;
        if (!await workersDrained()) return fail('unconfirmed');
        if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0) return fail('provider'); // Source: Serverless executionTime must be positive to compute job cost
        let asset: Asset;
        if (glb_gz_b64 !== undefined) {
          const glb = readInlineGlb(glb_gz_b64, boothPolicy.props.max_glb_mb * 1_000_000); // Source: SI decimal megabyte-to-byte conversion
          if (!glb || glb.includes(key)) return fail('provider');
          asset = { glb, cold: cold === true };
        } else {
          if (typeof modelUrl !== 'string' || !URL.canParse(modelUrl) || new URL(modelUrl).protocol !== 'https:'
            || modelUrl.includes(key)) return fail('provider');
          asset = { modelUrl };
        }
        const executionSeconds = Math.ceil(ms / 1000);
        const billedSeconds = worker ? executionSeconds + startupSeconds + policy.idleSeconds : executionSeconds;
        record({ kind: 'receipt', job, model: worker?.model ?? policy.model, executionSeconds, estimatedMicros: billedSeconds * microsPerSecond });
        return { ok: true, ...asset };
      }
      if (terminal(status.status)) return fail(await workersDrained() ? 'provider' : 'unconfirmed');
      await wait(policy.pollMs);
    }
  } catch { return stop('failure', job); }
}
