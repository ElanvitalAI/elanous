// kit/compute-grant — provider adapters. One grant object, many providers; RunPod first. 🔗 내부 문서 `COMPUTE-GRANT` §4
//
// An adapter gets the key from the relay for one run and nothing else keeps it: it is not returned, not logged, and any text that
// leaves the adapter (errors) is scrubbed of it. The adapter must end what it started (a pod is terminated in `finally`), and
// must stop at the job's deadline.
import { gunzipSync } from 'node:zlib';
import { setTimeout as delay } from 'node:timers/promises';
import { failureReason, HiggsfieldAuth, HiggsfieldFailure, limit, loadHiggsfieldPolicy } from '../higgsfield/auth.js';
import type { GrantJobSpec } from './policy.js';

export type ProviderKind = 'llm' | 'media' | 'gpu' | 'saas';
export type ProviderVerb = 'issue' | 'relay' | 'limit' | 'revoke';
/** The four verbs every provider adapter must declare — the loader checks exactly this list. */
export const PROVIDER_VERBS: readonly ProviderVerb[] = ['issue', 'relay', 'limit', 'revoke'];
export interface ProviderOperation { method: string; path: string }
export type ProviderAdapterSpec = { kind: ProviderKind; base: string } & Record<ProviderVerb, ProviderOperation>;

/** Parse untrusted policy data before it can be used as a provider endpoint. */
export function loadProviderAdapter(raw: unknown): ProviderAdapterSpec {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('provider adapter must be an object');
  const spec = raw as Record<string, unknown>;
  for (const verb of PROVIDER_VERBS) {
    const operation = spec[verb];
    if (!operation || typeof operation !== 'object' || Array.isArray(operation)) throw new Error(`provider adapter missing ${verb}`);
    const { method, path } = operation as Record<string, unknown>;
    if (typeof method !== 'string' || !['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(method) ||
        typeof path !== 'string' || !path.startsWith('/') || path.startsWith('//') || /[?#\\\\]/.test(path) || path.split('/').some(p => p === '..' || p === '.')) {
      throw new Error(`provider adapter invalid ${verb}`);
    }
  }
  if (!['llm', 'media', 'gpu', 'saas'].includes(String(spec.kind))) throw new Error('provider adapter invalid kind');
  if (typeof spec.base !== 'string') throw new Error('provider adapter invalid base');
  let base: URL;
  try { base = new URL(spec.base); } catch { throw new Error('provider adapter invalid base'); }
  if (base.protocol !== 'https:' || base.username || base.password || base.search || base.hash) throw new Error('provider adapter invalid base');
  return spec as unknown as ProviderAdapterSpec;
}

/** The request one verb of an adapter makes: `{name}` path segments are filled from `params` (URL-encoded); a missing one is refused. */
export function adapterRequest(spec: ProviderAdapterSpec, verb: ProviderVerb, params: Record<string, string> = {}): { method: string; url: string } {
  const { method, path } = spec[verb];
  const filled = path.replace(/\{([A-Za-z0-9_]+)\}/g, (_, name: string) => {
    const value = params[name];
    if (typeof value !== 'string' || !value) throw new Error(`provider adapter ${verb} needs ${name}`);
    return encodeURIComponent(value);
  });
  return { method, url: `${spec.base.replace(/\/+$/, '')}${filled}` };
}

export interface ProviderRunResult {
  ok: boolean;
  /** what the member sees (job output) — never provider account data */
  output: Record<string, unknown>;
  seconds: number;
  /** the real cost, in micro-USD (the relay settles min(cost, hold)) */
  costMicros: number;
  /** A rejected create with no billable task. */
  refusal?: 'provider-credit-out';
  /** a short reason when !ok — already scrubbed of the key */
  detail?: string;
  /** a resource this run started could not be confirmed stopped — the relay keeps the whole hold open (no further spend on it) */
  stillRunning?: boolean;
}
export interface ProviderRunCtx { key: string; jobRef: string; deadlineMs: number; signal?: AbortSignal; input?: Record<string, unknown>;
  /** just before the provider is asked: from here on it may cost money, so a caller who leaves no longer stops it */
  onBegin?(): void;
  /** the provider's worker is on it (a provider that holds work back says so) */
  onWorking?(): void;
  /** the provider took the work under this id */
  onTask?(id: string): void }
type ResumeCtx = Pick<ProviderRunCtx, 'key' | 'signal' | 'deadlineMs'> & { requestId: string };
export interface GrantProviderAdapter {
  resume?(job: GrantJobSpec, ctx: ResumeCtx): Promise<ProviderRunResult>;
  id: string;
  ready?: boolean;
  canRun?(job: GrantJobSpec): boolean;
  run(job: GrantJobSpec, ctx: ProviderRunCtx): Promise<ProviderRunResult>;
}

/** Mask the key in any text that may leave the relay: the key itself, its URL / base64 forms, any 12+ character piece of it
 *  (a truncated echo), anything shaped like a bearer or a RunPod key. Never throws. */
export function maskKey(text: string, key: string, max = 300): string {
  let t = String(text);
  if (key && key.length >= 8) {
    for (const form of new Set([key, encodeURIComponent(key), Buffer.from(key).toString('base64'), Buffer.from(key).toString('base64url')])) t = t.split(form).join('[key]');
    t = t.replace(/[A-Za-z0-9_+/=-]{12,}/g, (tok) => (key.includes(tok) ? '[key]' : tok));
  }
  return t.replace(/Bearer\s+\S+/gi, 'Bearer [key]').replace(/rpa_[A-Za-z0-9]{8,}/g, '[key]').slice(0, max);
}

/** A field name that carries credentials or request echoes is never returned, whatever the allow-list says. */
const SECRETISH_FIELD = /(key|token|secret|auth|bearer|password|header|cookie|credential)/i;

/** What a seat holder may see of a provider's output: only the job's declared fields (policy `output_fields`), only primitive
 *  values or arrays of primitives, each string masked; nested objects are dropped. */
export function sanitizeOutput(output: unknown, allowed: readonly string[], key: string): Record<string, string | number | boolean | null | Array<string | number | boolean | null>> {
  const out: Record<string, string | number | boolean | null | Array<string | number | boolean | null>> = {};
  if (!output || typeof output !== 'object' || Array.isArray(output)) return out;
  const prim = (v: unknown): string | number | boolean | null | undefined =>
    v === null ? null : typeof v === 'string' ? maskKey(v, key, 2048) : typeof v === 'number' ? (Number.isFinite(v) ? v : undefined) : typeof v === 'boolean' ? v : undefined;
  for (const field of allowed) {
    if (SECRETISH_FIELD.test(field) || !Object.prototype.hasOwnProperty.call(output, field)) continue;
    const v = (output as Record<string, unknown>)[field];
    if (Array.isArray(v)) { const arr = v.slice(0, 50).map(prim).filter((x): x is string | number | boolean | null => x !== undefined); out[field] = arr; continue; }
    const p = prim(v);
    if (p !== undefined) out[field] = p;
  }
  return out;
}

type Fetch = (url: string, init: RequestInit) => Promise<Response>;
interface RunPodDeps { fetch?: Fetch; sleep?: (ms: number) => Promise<void>; now?: () => number; pollMs?: number; endpoint?: string; callTimeoutMs?: number }

/** definitive = the provider answered «no» (nothing happened) · otherwise the call may have taken effect. */
export class RunPodCallError extends Error { constructor(message: string, readonly definitive: boolean) { super(message); } }

/** RunPod on-demand pod: pick the first allowed GPU type under the job's price cap → deploy → wait until the container runs →
 *  terminate. The output is the GPU that ran (gpu-probe). */
export function runpodAdapter(deps: RunPodDeps = {}): GrantProviderAdapter {
  const doFetch: Fetch = deps.fetch ?? ((u, i) => fetch(u, i));
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = deps.now ?? Date.now;
  const pollMs = deps.pollMs ?? 5000;
  const endpoint = deps.endpoint ?? 'https://api.runpod.io/graphql';

  const callTimeoutMs = deps.callTimeoutMs ?? 30_000;

  return {
    id: 'runpod',
    async run(job, ctx) {
      const started = now();
      const podName = `eln-grant-${ctx.jobRef}`;
      /** One GraphQL call with its own time limit. Cleanup calls ignore the run's cancel signal (stopping must still happen). */
      const gql = async <T>(query: string, variables: Record<string, unknown> = {}, opts: { cleanup?: boolean } = {}): Promise<T> => {
        const limit = AbortSignal.timeout(callTimeoutMs);
        const signal = !opts.cleanup && ctx.signal ? AbortSignal.any([ctx.signal, limit]) : limit;
        let res: Response;
        try { res = await doFetch(endpoint, { method: 'POST', headers: { authorization: `Bearer ${ctx.key}`, 'content-type': 'application/json' }, body: JSON.stringify({ query, variables }), signal }); }
        catch (e) { throw new RunPodCallError(`runpod unreachable: ${(e as Error)?.message ?? e}`, false); }
        const body = await res.json().catch(() => null) as { data?: T; errors?: Array<{ message?: string }> } | null;
        // A parsed GraphQL error is the server's answer (definitive) · a non-JSON or 5xx answer is not (the call may have taken effect).
        if (body?.errors?.length) throw new RunPodCallError(`runpod ${res.status}: ${body.errors.map((e) => e.message).join('; ')}`, res.status < 500);
        if (!res.ok || !body?.data) throw new RunPodCallError(`runpod ${res.status}: no data`, false);
        return body.data;
      };
      /** Pods this run started, found by their unique name (covers a deploy whose answer was lost). null = could not look. */
      const podsByName = async (): Promise<Array<{ id: string; costPerHr: number; gpu: string | null }> | null> => {
        try {
          const d = await gql<{ myself: { pods: Array<{ id: string; name: string; costPerHr: number; machine?: { gpuDisplayName?: string } | null }> } }>(
            'query { myself { pods { id name costPerHr machine { gpuDisplayName } } } }', {}, { cleanup: true });
          return d.myself.pods.filter((p) => p.name === podName).map((p) => ({ id: p.id, costPerHr: p.costPerHr, gpu: p.machine?.gpuDisplayName ?? null }));
        } catch { return null; }
      };
      const known = new Set<string>();
      let costPerHr = 0;
      let gpu: string | null = null;
      let deployUnknown = false;
      // The run itself; billing time is measured after the pods are terminated (a pod costs until it is gone).
      const attempt = async (): Promise<{ ok: boolean; output: Record<string, unknown>; detail?: string }> => {
        if (!job.image) return { ok: false, output: {}, detail: 'job has no worker image yet' };
        const { gpuTypes } = await gql<{ gpuTypes: Array<{ id: string; lowestPrice: { uninterruptablePrice: number | null } | null }> }>(
          'query { gpuTypes { id lowestPrice(input:{gpuCount:1}) { uninterruptablePrice } } }');
        const price = new Map(gpuTypes.map((g) => [g.id, g.lowestPrice?.uninterruptablePrice ?? null]));
        const candidates = job.gpuTypes.filter((id) => { const p = price.get(id); return typeof p === 'number' && p > 0 && p <= job.maxUsdPerHour; });
        if (candidates.length === 0) return { ok: false, output: {}, detail: 'no allowed GPU under the price cap right now' };
        let podId: string | null = null;
        let lastErr = '';
        for (const gpuTypeId of candidates) {
          try {
            const d = await gql<{ podFindAndDeployOnDemand: { id: string; costPerHr: number; machine?: { gpuDisplayName?: string } | null } }>(
              `mutation Deploy($input: PodFindAndDeployOnDemandInput) { podFindAndDeployOnDemand(input: $input) { id costPerHr machine { gpuDisplayName } } }`,
              { input: { cloudType: 'ALL', gpuCount: 1, gpuTypeId, name: podName, imageName: job.image, containerDiskInGb: 10, volumeInGb: 0, minVcpuCount: 1, minMemoryInGb: 4, startSsh: false, supportPublicIp: false } });
            podId = d.podFindAndDeployOnDemand.id;
            costPerHr = d.podFindAndDeployOnDemand.costPerHr;
            gpu = d.podFindAndDeployOnDemand.machine?.gpuDisplayName ?? gpuTypeId;
          } catch (e) {
            lastErr = maskKey((e as Error).message, ctx.key);
            if (e instanceof RunPodCallError && e.definitive) continue; // the server said no — the next GPU type is safe to try
            // The answer was lost: the pod may exist. Look it up by name and never deploy a second one.
            const found = await podsByName();
            if (found === null) { deployUnknown = true; return { ok: false, output: {}, detail: `deploy outcome unknown (${lastErr})` }; }
            if (found[0]) { podId = found[0].id; costPerHr = found[0].costPerHr; gpu = found[0].gpu ?? gpuTypeId; }
            for (const p of found) known.add(p.id);
            // not listed yet ≠ not created: keep the outcome open so the final cleanup looks again (and stops it if it appears)
            if (!podId) { deployUnknown = true; return { ok: false, output: {}, detail: `deploy outcome unknown (${lastErr})` }; }
          }
          if (podId) { known.add(podId); break; }
        }
        if (!podId) return { ok: false, output: {}, detail: `no GPU could start (${lastErr})` };
        if (costPerHr > job.maxUsdPerHour) return { ok: false, output: { gpu }, detail: 'GPU price above the cap — stopped at once' };
        while (now() < ctx.deadlineMs && !ctx.signal?.aborted) {
          const p = await gql<{ pod: { desiredStatus: string; runtime: { uptimeInSeconds: number; gpus: Array<{ id: string }> | null } | null } | null }>(
            'query Pod($input: PodFilter) { pod(input: $input) { desiredStatus runtime { uptimeInSeconds gpus { id } } } }', { input: { podId } });
          if (p.pod?.runtime && (p.pod.runtime.gpus?.length ?? 0) > 0) return { ok: true, output: { gpu, startedInSeconds: Math.round((now() - started) / 1000) } };
          await sleep(pollMs);
        }
        return { ok: false, output: { gpu }, detail: ctx.signal?.aborted ? 'stopped' : 'the GPU did not come up before the deadline' };
      };
      let r: { ok: boolean; output: Record<string, unknown>; detail?: string };
      try { r = await attempt(); } catch (e) { r = { ok: false, output: gpu ? { gpu } : {}, detail: maskKey((e as Error).message, ctx.key) }; }
      // End everything this run started: every pod we know of ⊕ any pod carrying this run's name. Terminate retries ignore the
      // run's cancel signal. Confirmed = each known pod's terminate answered and a final name lookup shows none left.
      const terminate = async (id: string): Promise<boolean> => {
        for (let i = 0; i < 3; i++) {
          try { await gql('mutation Term($input: PodTerminateInput!) { podTerminate(input: $input) }', { input: { podId: id } }, { cleanup: true }); return true; } catch { await sleep(1000); }
        }
        return false;
      };
      let confirmed = true;
      const foundBeforeCleanup = known.size > 0;
      if (known.size > 0 || deployUnknown) {
        const ended = new Set<string>();
        for (const id of known) if (await terminate(id)) ended.add(id);
        confirmed = false;
        // A terminated pod leaves the account list a little later — look up to 3 times, terminating anything new by name.
        for (let i = 0; i < 3; i++) {
          const left = await podsByName();
          if (left === null) break;
          // An empty list proves «stopped» only for pods we know of. A deploy whose answer was lost and whose pod never showed
          // up cannot be proven absent → stays unconfirmed (the relay charges the hold and pauses the grant for the sharer).
          if (left.length === 0) { confirmed = !deployUnknown || foundBeforeCleanup || known.size > 0; break; }
          for (const p of left) { known.add(p.id); if (!ended.has(p.id) && (await terminate(p.id))) ended.add(p.id); }
          await sleep(2000);
        }
      }
      const seconds = (now() - started) / 1000;
      const costMicros = Math.ceil((seconds / 3600) * costPerHr * 1e6);
      if (!confirmed) {
        const ids = [...known].join(',') || podName;
        return { ok: false, output: r.output, seconds, costMicros, stillRunning: true, detail: `${r.detail ? `${r.detail} · ` : ''}pod ${ids} may still be running — terminate it in RunPod` };
      }
      return { ok: r.ok, output: r.output, seconds, costMicros, ...(r.detail ? { detail: r.detail } : {}) };
    },
  };
}

interface MeshyDeps { fetch?: Fetch; sleep?: (ms: number) => Promise<void>; now?: () => number; pollMs?: number; apiBase?: string; callTimeoutMs?: number;
  /** tasks this relay keeps open at Meshy at once — under the account's concurrent-task cap (Pro 10), so a full class queues here
   *  instead of meeting Meshy's 429 `NoMorePendingTasks` */
  maxConcurrent?: number }
type MeshyTask = { id?: string; status?: string; progress?: number; model_urls?: Record<string, unknown> | null; thumbnail_url?: unknown; task_error?: { message?: unknown } | null };

/** Meshy AI (3D generation) — the first media provider (GRANT-PROVIDER-MESHY · COMPUTE-GRANT §9e). A text → 3D preview task:
 *  create → poll until it ends or the deadline → the model link. The key stays on the relay; a seat holder sends only a prompt
 *  (`input.prompt`) — the model (`image` = Meshy's `ai_model`) and options are the policy's. Meshy prices per task, so the run
 *  settles at the job's `usd_per_run` once a task was created (a create that was refused costs 0). Nothing keeps running on our
 *  side after the deadline: a task Meshy still works on is already paid for, so there is nothing to stop. */
export function meshyAdapter(deps: MeshyDeps = {}): GrantProviderAdapter {
  const doFetch: Fetch = deps.fetch ?? ((u, i) => fetch(u, i));
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = deps.now ?? Date.now;
  const pollMs = deps.pollMs ?? 5000;
  const apiBase = (deps.apiBase ?? 'https://api.meshy.ai').replace(/\/+$/, '');
  const callTimeoutMs = deps.callTimeoutMs ?? 30_000;
  // the class queue: a run waits here (until its deadline) for one of `maxConcurrent` places before a task is created
  const maxConcurrent = Math.max(1, deps.maxConcurrent ?? 8);
  let open = 0;
  const waiters: Array<() => void> = [];
  const enter = async (deadlineMs: number, signal?: AbortSignal): Promise<boolean> => {
    for (;;) {
      // checked again after every wake: a run whose deadline passed (or that was stopped) while it waited never starts a task
      if (now() >= deadlineMs || signal?.aborted) {
        if (open < maxConcurrent) waiters.shift()?.(); // the place this wake freed goes on to the next in line
        return false;
      }
      if (open < maxConcurrent) break;
      // woken only by a run leaving — every open run ends by its own deadline, so the queue always moves
      await new Promise<void>((r) => waiters.push(r));
    }
    open++;
    return true;
  };
  const leave = () => { open--; waiters.shift()?.(); };
  const pollPathOf = (job: GrantJobSpec, id: string) =>
    job.meshyTask === 'image-to-3d' ? `/openapi/v1/image-to-3d/${encodeURIComponent(id)}` : `/openapi/v2/text-to-3d/${encodeURIComponent(id)}`;
  const validTaskId = /^[A-Za-z0-9-]{8,80}$/;
  return {
    id: 'meshy',
    async resume(job, ctx) {
      const started = now();
      const done = (ok: boolean, output: Record<string, unknown>, detail?: string): ProviderRunResult =>
        ({ ok, output, seconds: (now() - started) / 1000, costMicros: 0, ...(detail ? { detail: maskKey(detail, ctx.key) } : {}) });
      if (!validTaskId.test(ctx.requestId)) return done(false, {}, 'invalid-request-id');
      if (ctx.signal?.aborted) return done(false, { taskId: ctx.requestId }, 'stopped');
      if (now() >= ctx.deadlineMs) return done(false, { taskId: ctx.requestId, requestId: ctx.requestId }, 'poll-timeout');
      let r: { status: number; body: any };
      try {
        const remainingMs = Math.max(1, ctx.deadlineMs - now());
        const limit = AbortSignal.timeout(Math.min(callTimeoutMs, remainingMs));
        const res = await doFetch(`${apiBase}${pollPathOf(job, ctx.requestId)}`, {
          method: 'GET',
          headers: { authorization: `Bearer ${ctx.key}`, 'content-type': 'application/json' },
          signal: ctx.signal ? AbortSignal.any([ctx.signal, limit]) : limit,
        });
        r = { status: res.status, body: await res.json().catch(() => null) };
      } catch (e) {
        if (ctx.signal?.aborted) return done(false, { taskId: ctx.requestId }, 'stopped');
        if (now() >= ctx.deadlineMs) return done(false, { taskId: ctx.requestId, requestId: ctx.requestId }, 'poll-timeout');
        return done(false, { taskId: ctx.requestId }, `meshy unreachable: ${(e as Error)?.message ?? e}`);
      }
      if (r.status === 429) return done(false, { taskId: ctx.requestId, requestId: ctx.requestId }, 'poll-timeout');
      if (r.status !== 200 || !r.body || typeof r.body !== 'object') {
        return done(false, { taskId: ctx.requestId }, `meshy answered ${r.status}`);
      }
      const t = r.body as MeshyTask;
      if (t.status === 'SUCCEEDED') {
        const glb = typeof t.model_urls?.glb === 'string' ? t.model_urls.glb : null;
        return glb
          ? done(true, { taskId: ctx.requestId, requestId: ctx.requestId, modelUrl: glb, thumbnailUrl: typeof t.thumbnail_url === 'string' ? t.thumbnail_url : null, format: 'glb' })
          : done(false, { taskId: ctx.requestId }, 'meshy finished without a model link');
      }
      if (t.status === 'PENDING' || t.status === 'IN_PROGRESS') {
        return done(false, { taskId: ctx.requestId, requestId: ctx.requestId }, 'poll-timeout');
      }
      if (t.status === 'FAILED' || t.status === 'CANCELED' || t.status === 'EXPIRED') {
        return done(false, { taskId: ctx.requestId }, 'job-failed');
      }
      return done(false, { taskId: ctx.requestId }, 'invalid-response');
    },
    async run(job, ctx) {
      const started = now();
      const price = job.usdPerRun != null ? Math.ceil(job.usdPerRun * 1e6) : 0;
      const done = (ok: boolean, output: Record<string, unknown>, charged: boolean, detail?: string): ProviderRunResult =>
        ({ ok, output, seconds: (now() - started) / 1000, costMicros: charged ? price : 0, ...(detail ? { detail: maskKey(detail, ctx.key) } : {}) });
      // the Meshy task this job creates: text → 3D (input.prompt) or image → 3D (input.image_b64 · same upload form as image-to-3d)
      const image = job.meshyTask === 'image-to-3d';
      let createPath: string; let createBody: string;
      const pollPath = (id: string) => pollPathOf(job, id);
      if (image) {
        const b64 = typeof ctx.input?.image_b64 === 'string' ? ctx.input.image_b64.replace(/\s+/g, '') : '';
        const head = /^[A-Za-z0-9+/]{16,}={0,2}$/.test(b64) ? Buffer.from(b64.slice(0, 24), 'base64') : Buffer.alloc(0);
        const mime = head[0] === 0xff && head[1] === 0xd8 ? 'image/jpeg' : head.subarray(0, 4).toString('latin1') === '\x89PNG' ? 'image/png'
          : head.subarray(0, 4).toString('latin1') === 'RIFF' && head.subarray(8, 12).toString('latin1') === 'WEBP' ? 'image/webp' : null;
        if (!mime) return done(false, {}, false, 'give one JPG, PNG or WebP photo (input.image_b64)');
        // the photo size is checked on its decoded bytes before Meshy is asked (review r1 · #46494): the relay body cap counts base64
        // plus JSON, so a photo a little over the limit could slip past it and be created and charged
        const bytes = Math.floor((b64.length * 3) / 4) - (b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0);
        if (job.maxImageBytes && bytes > job.maxImageBytes) return done(false, {}, false, `photo too large — at most ${Math.floor(job.maxImageBytes / 1048576)} MB (this one is ${(bytes / 1048576).toFixed(1)} MB)`);
        createPath = '/openapi/v1/image-to-3d';
        createBody = JSON.stringify({ image_url: `data:${mime};base64,${b64}`, ai_model: job.image, should_texture: true, ...(job.meshyPbr ? { enable_pbr: true } : {}), ...(job.meshyTextureResolution ? { texture_resolution: job.meshyTextureResolution } : {}), target_formats: ['glb'], ...(job.meshyMaxFaces ? { should_remesh: true, topology: 'triangle', target_polycount: job.meshyMaxFaces } : {}) });
      } else {
        const prompt = typeof ctx.input?.prompt === 'string' ? ctx.input.prompt.replace(/[\u0000-\u001f\u007f]/g, ' ').trim() : '';
        if (!prompt || prompt.length > 600) return done(false, {}, false, 'give a prompt of 1–600 characters (input.prompt)');
        createPath = '/openapi/v2/text-to-3d';
        createBody = JSON.stringify({ mode: 'preview', prompt, ai_model: job.image });
      }
      if (!job.image) return done(false, {}, false, 'job has no model yet');
      const call = async (path: string, init: RequestInit = {}): Promise<{ status: number; body: any }> => {
        const limit = AbortSignal.timeout(callTimeoutMs);
        const res = await doFetch(`${apiBase}${path}`, { ...init, headers: { authorization: `Bearer ${ctx.key}`, 'content-type': 'application/json' }, signal: ctx.signal ? AbortSignal.any([ctx.signal, limit]) : limit });
        if (init.method === 'POST' && res.status >= 400 && res.status < 500) {
          const text = await res.text().catch(() => '');
          try { return { status: res.status, body: JSON.parse(text) }; }
          catch { return { status: res.status, body: text }; }
        }
        return { status: res.status, body: await res.json().catch(() => null) };
      };
      if (!(await enter(ctx.deadlineMs, ctx.signal))) return done(false, {}, false, 'the class queue for 3D did not move before the deadline — try again');
      ctx.onBegin?.();
      try { return await task(); } finally { leave(); }
      async function task(): Promise<ProviderRunResult> {
      let taskId: string;
      try {
        let r = await call(createPath, { method: 'POST', body: createBody });
        // A create 429 leaves no task. Recheck the deadline after sleeping before posting again.
        while (r.status === 429 && now() < ctx.deadlineMs && !ctx.signal?.aborted) {
          await sleep(Math.min(pollMs, ctx.deadlineMs - now()));
          if (now() >= ctx.deadlineMs || ctx.signal?.aborted) break;
          r = await call(createPath, { method: 'POST', body: createBody });
        }
        if (r.status === 429) return done(false, {}, false, ctx.signal?.aborted ? 'stopped' : 'rate-limited');
        if (r.status >= 400 && r.status < 500) {
          const message = r.body?.message ?? r.body?.error?.message ?? r.body?.error ?? r.body;
          const empty = r.status === 402 || (typeof message === 'string' && /\binsufficient[\s_-]+(?:credits?|balance)\b/i.test(message));
          if (empty) return { ...done(false, {}, false), refusal: 'provider-credit-out' };
          return done(false, {}, false, 'The 3D service refused the task.');
        }
        if (r.status !== 200 && r.status !== 202 || typeof r.body?.result !== 'string') return done(false, {}, true, `meshy answered ${r.status} — the task may have started`);
        taskId = r.body.result;
      } catch (e) {
        // no answer: a task may exist and be charged — counted at its price (the budget is never over-promised)
        return done(false, {}, true, `meshy unreachable: ${(e as Error)?.message ?? e}`);
      }
      if (!validTaskId.test(taskId)) return done(false, {}, true, 'meshy gave an unexpected task id');
      ctx.onTask?.(taskId);
      while (now() < ctx.deadlineMs && !ctx.signal?.aborted) {
        let t: MeshyTask | null = null;
        try { const r = await call(pollPath(taskId)); if (r.status === 200) t = r.body as MeshyTask; } catch { /* poll again */ }
        if (t?.status === 'SUCCEEDED') {
          const glb = typeof t.model_urls?.glb === 'string' ? t.model_urls.glb : null;
          return glb ? done(true, { taskId, requestId: taskId, modelUrl: glb, thumbnailUrl: typeof t.thumbnail_url === 'string' ? t.thumbnail_url : null, format: 'glb' }, true)
            : done(false, { taskId }, true, 'meshy finished without a model link');
        }
        if (t?.status === 'FAILED' || t?.status === 'CANCELED' || t?.status === 'EXPIRED') return done(false, { taskId }, true, 'The 3D task did not finish.');
        await sleep(pollMs);
      }
      return done(false, { taskId, requestId: taskId }, true, 'poll-timeout');
      }
    },
  };
}

interface RunPodServerlessDeps {
  host?: { endpoint: string; usdPerHour: number };
  fetch?: Fetch;
  now?: () => number;
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
}

function waitForRunPod(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise(resolve => {
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', finish);
      resolve();
    };
    const timer = setTimeout(finish, ms);
    signal.addEventListener('abort', finish, { once: true });
    if (signal.aborted) finish();
  });
}

const BASE64 = /^[A-Za-z0-9+/]+={0,2}(?![\s\S])/;
function base64Size(s: unknown, maxBytes: number): number {
  if (typeof s !== 'string' || s.length > Math.ceil(maxBytes / 3) * 4 || s.length % 4 || !BASE64.test(s)) return 0;
  const bytes = s.length / 4 * 3 - (s.endsWith('==') ? 2 : s.endsWith('=') ? 1 : 0);
  return bytes <= maxBytes ? bytes : 0;
}

type RunPodReply = { id?: unknown; status?: unknown; executionTime?: unknown; output?: { glb_gz_b64?: unknown } };

/** Run → poll → retain GLB. Provider error bodies and identifiers stay off the seat wire and audit trail.
 *  TTL bounds a run even when submission or cancellation cannot be confirmed. */
export function runpodServerlessAdapter(deps: RunPodServerlessDeps = {}): GrantProviderAdapter {
  const host = deps.host;
  const ready = !!host && /^[A-Za-z0-9_-]+$/.test(host.endpoint) && Number.isFinite(host.usdPerHour) && host.usdPerHour > 0;
  const canRun = (job: GrantJobSpec) => !!(ready && host && job.serverless && host.usdPerHour <= job.maxUsdPerHour);
  const doFetch = deps.fetch ?? ((url, init) => fetch(url, init));
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? waitForRunPod;
  return {
    id: 'runpod-serverless',
    ready,
    canRun,
    async run(job, ctx) {
      const started = now();
      const fail = (detail: string): ProviderRunResult =>
        ({ ok: false, output: {}, seconds: (now() - started) / 1000, costMicros: 0, detail });
      const config = job.serverless;
      if (!host || !config || !canRun(job)) return fail('RunPod Serverless is unavailable');
      const image = ctx.input?.image_b64;
      const model = ctx.input?.model ?? config.defaultModel;
      if (!base64Size(image, config.maxPhotoBytes) || (model !== 'preview' && model !== 'quality')) {
        return fail('Give a photo as base64 and choose preview or quality');
      }
      const base = `https://api.runpod.ai/v2/${host.endpoint}`;
      // the run's own time counts from the moment a worker has it; until then it may be held back, which costs nothing
      const ownMs = ctx.deadlineMs - started;
      const heldMs = config.heldSeconds * 1000;
      let deadline = ctx.deadlineMs + heldMs;
      let working = false;
      const remaining = () => deadline - now();
      const stopped = () => ctx.signal?.aborted || remaining() <= 0;
      const call = async (path: string, kind: 'submit' | 'status' | 'cancel', body?: object): Promise<RunPodReply> => {
        const limit = AbortSignal.timeout(Math.max(1, kind === 'cancel' ? config.requestMs : Math.min(config.requestMs, remaining())));
        const signal = kind === 'status' && ctx.signal ? AbortSignal.any([limit, ctx.signal]) : limit;
        const res = await doFetch(`${base}/${path}`, {
          method: kind === 'status' ? 'GET' : 'POST',
          redirect: 'error',
          headers: { authorization: `Bearer ${ctx.key}`, 'content-type': 'application/json' },
          signal, body: body && JSON.stringify(body),
        });
        if (!res.ok || !res.body) {
          await res.body?.cancel();
          throw new Error('RunPod request failed');
        }
        const reader = res.body.getReader();
        const chunks: Uint8Array[] = [];
        let size = 0;
        try {
          for (;;) {
            const { value, done } = await reader.read();
            if (done) break;
            size += value.byteLength;
            if (size > (kind === 'status' ? config.maxResultBase64Bytes : 0) + config.responseMetadataBytes) {
              await reader.cancel();
              throw new Error('RunPod response too large');
            }
            chunks.push(value);
          }
        } finally {
          reader.releaseLock();
        }
        return JSON.parse(Buffer.concat(chunks).toString('utf8')) as RunPodReply;
      };
      let id: string | undefined;
      let detail = 'RunPod did not return a valid GLB';
      try {
        if (stopped()) return fail('RunPod run stopped before submission');
        // Read the bounded submission response even if the seat disconnects so we can cancel the job by id.
        const budgetMs = Math.floor(remaining());
        const submitted = await call('run', 'submit', {
          input: { image_b64: image, model: config.models[model], texture_size: config.textureSize, decimation: config.decimation },
          policy: { executionTimeout: Math.min(budgetMs, Math.floor(ownMs)), ttl: budgetMs },
        });
        if (typeof submitted.id !== 'string' || !/^[A-Za-z0-9_-]+$/.test(submitted.id)) return fail('RunPod submission could not be confirmed');
        id = submitted.id;
        while (!stopped()) {
          const result = await call(`status/${id}`, 'status');
          if (stopped()) break;
          if (result.status !== 'IN_QUEUE' && !working) {
            working = true;
            deadline = Math.min(deadline, now() + ownMs);
            ctx.onWorking?.();
          }
          if (result.status === 'COMPLETED') {
            const encoded = result.output?.glb_gz_b64;
            const ms = result.executionTime;
            if (typeof encoded !== 'string' || encoded.length > config.maxResultBase64Bytes ||
                !base64Size(encoded, config.maxResultBase64Bytes) ||
                typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) break;
            const glb = gunzipSync(Buffer.from(encoded, 'base64'), { maxOutputLength: config.maxGlbBytes });
            if (glb.subarray(0, 4).toString('latin1') !== 'glTF' || glb.includes(ctx.key)) break;
            const seconds = ms / 1000;
            const costMicros = Math.ceil(Math.min(seconds, job.maxSeconds) * host.usdPerHour * 1e6 / 3600);
            return { ok: true, output: { modelUrl: glb, format: 'glb' }, seconds, costMicros };
          }
          if (result.status !== 'IN_QUEUE' && result.status !== 'IN_PROGRESS') {
            detail = 'RunPod job failed';
            break;
          }
          await sleep(Math.min(config.pollMs, remaining()), ctx.signal ?? AbortSignal.timeout(Math.max(1, remaining())));
        }
      } catch {
        if (!id) detail = 'RunPod submission could not be confirmed';
      }
      if (stopped()) detail = ctx.signal?.aborted ? 'RunPod job canceled by seat' : 'RunPod job exceeded its deadline';
      if (id) {
        try {
          const canceled = await call(`cancel/${id}`, 'cancel');
          if (canceled.status !== 'CANCELLED' && canceled.status !== 'COMPLETED' && canceled.status !== 'FAILED' &&
              canceled.status !== 'TIMED_OUT') detail += ' (cancellation unconfirmed)';
        } catch { detail += ' (cancellation unconfirmed)'; }
      }
      return fail(detail);
    },
  };
}

/** The kit owns signed uploads and authenticated requests. GrantFiles alone downloads the finished movie. */
export function higgsfieldAdapter(deps: { fetch?: Fetch; sleep?: (ms: number, signal: AbortSignal) => Promise<void>; apiBase?: string; now?: () => number } = {}): GrantProviderAdapter {
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? ((ms: number, signal: AbortSignal) => delay(ms, undefined, { signal }));
  const policy = loadHiggsfieldPolicy();
  if (deps.apiBase) policy.apiBase = deps.apiBase;
  const { seatVideo: video } = policy;
  return {
    id: 'higgsfield',
    resume: execute,
    run: execute,
  };

  async function execute(job: GrantJobSpec, ctx: ProviderRunCtx | ResumeCtx): Promise<ProviderRunResult> {
    const started = now();
    const fail = (detail: string): ProviderRunResult => ({
      ok: false, output: {}, seconds: (now() - started) / 1000, costMicros: 0, detail: maskKey(detail, ctx.key),
    });
    const resume = 'requestId' in ctx;
    let runInput: { bytes: Buffer<ArrayBuffer>; type: string; prompt: string; seconds: number } | undefined;
    if (!resume) {
      const { image_b64: image, prompt, seconds } = ctx.input ?? {};
      if (!job.usdPerRun || !job.maxImageBytes || typeof image !== 'string' ||
          !base64Size(image, Math.min(job.maxImageBytes, limit(policy.maxInputBytes))) ||
          typeof prompt !== 'string' || !prompt.trim() || typeof seconds !== 'number' || !video.durations.includes(seconds) || (job.durations !== undefined && !job.durations.includes(seconds)) ||
          (job.durations === undefined && job.usdPerSecond !== undefined && seconds * job.usdPerSecond > job.usdPerRun)) {
        return fail('unsupported-input');
      }
      const bytes = Buffer.from(image, 'base64');
      const type = bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) ? 'image/png'
        : bytes.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex')) ? 'image/jpeg'
        : bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP' ? 'image/webp' : null;
      if (!type) return fail('unsupported-input');
      runInput = { bytes, type, prompt: prompt.trim(), seconds };
    }
    const deadline = AbortSignal.timeout(limit(ctx.deadlineMs - started));
    const signal = ctx.signal ? AbortSignal.any([deadline, ctx.signal]) : deadline;
    const expired = () => deadline.aborted || now() >= ctx.deadlineMs;
    const check = () => {
      signal.throwIfAborted();
      if (expired()) throw new HiggsfieldFailure('poll-timeout');
    };
    const price = resume ? 0 : Math.ceil((job.usdPerRun ?? 0) * 1e6);
    let acceptedId: string | undefined;
    const auth = new HiggsfieldAuth({
      policy,
      keyStore: { get: async () => ctx.key, set: async () => { throw new Error('read-only'); } },
      fetch: (url, init) => {
        check();
        const request = { ...init, signal: init.signal ? AbortSignal.any([signal, init.signal]) : signal };
        return deps.fetch ? deps.fetch(url.href, request) : fetch(url, request);
      },
    });
    try {
      const output = await auth.session(async session => {
        const safeUrl = (value: unknown) => {
          if (typeof value !== 'string' || session.containsSecret(value)) throw new HiggsfieldFailure('invalid-response');
          const url = new URL(value);
          if (url.protocol !== 'https:' || url.username || url.password) throw new HiggsfieldFailure('invalid-response');
          return url.href;
        };
        let result: Record<string, unknown>;
        if (resume) {
          const path = policy.statusPrefix + encodeURIComponent(ctx.requestId) + policy.statusSuffix;
          result = { request_id: ctx.requestId, status_url: new URL(path, policy.apiBase).href };
        } else {
          const imageUrl = safeUrl(await session.upload(new Blob([runInput!.bytes], { type: runInput!.type })));
          result = await session.submit('video', video.path, {
            image_url: imageUrl, prompt: runInput!.prompt, duration: runInput!.seconds, resolution: video.resolution,
          }, []) as Record<string, unknown>;
        }
        const { request_id: requestId, status_url: statusUrl } = result;
        if (typeof requestId !== 'string' || !requestId || session.containsSecret(requestId)) throw new HiggsfieldFailure('invalid-response');
        acceptedId = requestId;
        const maxPolls = limit(policy.maxPolls);
        for (let poll = 0; poll <= maxPolls; poll++) {
          check();
          if (poll) {
            if (poll > 1) await sleep(limit(policy.pollIntervalMs), signal);
            check();
            try {
              result = await session.status(requestId, statusUrl) as Record<string, unknown>;
            } catch (error) {
              // Only status is safe to retry. A throttled lookup still consumes a poll.
              if (failureReason(error) !== 'rate-limited') throw error;
              continue;
            }
            check();
          }
          if (result.status === 'completed') {
            const videoUrl = safeUrl((result.video as { url?: unknown } | undefined)?.url);
            return sanitizeOutput({ requestId, videoUrl, format: 'mp4' }, job.outputFields, ctx.key);
          }
          if (resume && poll && (result.status === 'queued' || result.status === 'in_progress')) throw new HiggsfieldFailure('poll-timeout');
          if (result.status !== 'queued' && result.status !== 'in_progress' && !(poll === 0 && result.status === undefined)) {
            throw new HiggsfieldFailure(typeof result.status === 'string' ? 'job-failed' : 'invalid-response');
          }
        }
        throw new HiggsfieldFailure('poll-timeout');
      });
      return { ok: true, output, seconds: (now() - started) / 1000, costMicros: price };
    } catch (error) {
      const failure = fail(ctx.signal?.aborted ? 'stopped' : expired() ? 'poll-timeout' : failureReason(error));
      if (acceptedId && failure.detail === 'poll-timeout') {
        return { ...failure, output: sanitizeOutput({ requestId: acceptedId }, job.outputFields, ctx.key), costMicros: price };
      }
      return failure;
    }
  }
}
