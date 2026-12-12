// kit/compute-grant — provider adapters. One grant object, many providers; RunPod first. 🔗 내부 문서 `COMPUTE-GRANT` §4
//
// An adapter gets the key from the relay for one run and nothing else keeps it: it is not returned, not logged, and any text that
// leaves the adapter (errors) is scrubbed of it. The adapter must end what it started (a pod is terminated in `finally`), and
// must stop at the job's deadline.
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
  /** a short reason when !ok — already scrubbed of the key */
  detail?: string;
  /** a resource this run started could not be confirmed stopped — the relay keeps the whole hold open (no further spend on it) */
  stillRunning?: boolean;
}
export interface ProviderRunCtx { key: string; jobRef: string; deadlineMs: number; signal?: AbortSignal; input?: Record<string, unknown> }
export interface GrantProviderAdapter {
  id: string;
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
 *  terminate. v1 output = the GPU that ran (gpu-probe); image-to-3d plugs its worker image and result fetch in here (M2). */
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
  return {
    id: 'meshy',
    async run(job, ctx) {
      const started = now();
      const price = job.usdPerRun != null ? Math.ceil(job.usdPerRun * 1e6) : 0;
      const done = (ok: boolean, output: Record<string, unknown>, charged: boolean, detail?: string): ProviderRunResult =>
        ({ ok, output, seconds: (now() - started) / 1000, costMicros: charged ? price : 0, ...(detail ? { detail: maskKey(detail, ctx.key) } : {}) });
      const prompt = typeof ctx.input?.prompt === 'string' ? ctx.input.prompt.replace(/[\u0000-\u001f\u007f]/g, ' ').trim() : '';
      if (!prompt || prompt.length > 600) return done(false, {}, false, 'give a prompt of 1–600 characters (input.prompt)');
      if (!job.image) return done(false, {}, false, 'job has no model yet');
      const call = async (path: string, init: RequestInit = {}): Promise<{ status: number; body: any }> => {
        const limit = AbortSignal.timeout(callTimeoutMs);
        const res = await doFetch(`${apiBase}${path}`, { ...init, headers: { authorization: `Bearer ${ctx.key}`, 'content-type': 'application/json' }, signal: ctx.signal ? AbortSignal.any([ctx.signal, limit]) : limit });
        return { status: res.status, body: await res.json().catch(() => null) };
      };
      if (!(await enter(ctx.deadlineMs, ctx.signal))) return done(false, {}, false, 'the class queue for 3D did not move before the deadline — try again');
      try { return await task(); } finally { leave(); }
      async function task(): Promise<ProviderRunResult> {
      let taskId: string;
      try {
        let r = await call('/openapi/v2/text-to-3d', { method: 'POST', body: JSON.stringify({ mode: 'preview', prompt, ai_model: job.image }) });
        // 429 = Meshy's own rate / pending-task cap: nothing was created — wait (Retry-After or one poll) and ask again until the deadline
        while (r.status === 429 && now() < ctx.deadlineMs && !ctx.signal?.aborted) {
          await sleep(pollMs);
          r = await call('/openapi/v2/text-to-3d', { method: 'POST', body: JSON.stringify({ mode: 'preview', prompt, ai_model: job.image }) });
        }
        if (r.status >= 400 && r.status < 500) return done(false, {}, false, `meshy refused the task (${r.status}): ${String(r.body?.message ?? '')}`);
        if (r.status !== 200 && r.status !== 202 || typeof r.body?.result !== 'string') return done(false, {}, true, `meshy answered ${r.status} — the task may have started`);
        taskId = r.body.result;
      } catch (e) {
        // no answer: a task may exist and be charged — counted at its price (the budget is never over-promised)
        return done(false, {}, true, `meshy unreachable: ${(e as Error)?.message ?? e}`);
      }
      if (!/^[A-Za-z0-9-]{8,80}$/.test(taskId)) return done(false, {}, true, 'meshy gave an unexpected task id');
      while (now() < ctx.deadlineMs && !ctx.signal?.aborted) {
        let t: MeshyTask | null = null;
        try { const r = await call(`/openapi/v2/text-to-3d/${taskId}`); if (r.status === 200) t = r.body as MeshyTask; } catch { /* poll again */ }
        if (t?.status === 'SUCCEEDED') {
          const glb = typeof t.model_urls?.glb === 'string' ? t.model_urls.glb : null;
          return glb ? done(true, { taskId, modelUrl: glb, thumbnailUrl: typeof t.thumbnail_url === 'string' ? t.thumbnail_url : null, format: 'glb' }, true)
            : done(false, { taskId }, true, 'meshy finished without a model link');
        }
        if (t?.status === 'FAILED' || t?.status === 'CANCELED' || t?.status === 'EXPIRED') return done(false, { taskId }, true, `meshy task ${t.status.toLowerCase()}: ${String(t.task_error?.message ?? '')}`);
        await sleep(pollMs);
      }
      return done(false, { taskId }, true, ctx.signal?.aborted ? 'stopped' : 'the model was not ready before the deadline');
      }
    },
  };
}
