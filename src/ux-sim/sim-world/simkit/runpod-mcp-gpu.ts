import { resolve } from 'node:path';
import type { GpuEvent, GpuPolicy } from '../../../kit/runpod-gpu/contract.js';
import { runImageTo3d } from '../../../kit/runpod-gpu/run.js';
import type { SimWorldScenario } from '../types.js';

const policy: GpuPolicy = {
  mcpUrl: 'https://mcp.example.test/', serverlessUrl: 'https://jobs.example.test/v2/',
  gpuPool: 'sim-pool', gpuType: 'sim-card', model: 'sim-image-to-3d',
  secretRef: 'sim-secret-ref', idleSeconds: 5, pollMs: 1000, requestMs: 2000,
};
const approval = {
  line: 'sim-approved-line', endpoint: 'sim-endpoint', workerImage: 'sim-worker',
  maxSeconds: 60, startupSeconds: 60, maxMicros: 20_000, microsPerSecond: 100, // 출처: 내부 문서 `MANUAL-runpod-mcp-gpu` synthetic approval for this scenario pack
};
const photoPath = resolve(import.meta.dir, '../../../../apps/desktop/src/booth-studio/fixtures/golden-v1/01-reception-counter.jpg');
const modelUrl = 'https://artifacts.example.test/reception-counter.glb';
const key = 'sim-secret-never-written';
const modes = ['complete', 'secret', 'stop', 'budget', 'unconfirmed'] as const;

export const simWorldScenarios: SimWorldScenario[] = modes.map(mode => ({
  id: 'RUNPOD-MCP-GPU-' + mode.toUpperCase(),
  title: 'RunPod Serverless image-to-3D: ' + mode,
  async run(ctx) {
    const photo = Buffer.from(await Bun.file(photoPath).arrayBuffer()).toString('base64');
    const abort = new AbortController();
    let job = '';
    let live = false;
    let canceled = false;
    let reserved = false;
    let sentPhoto = false;
    let now = 0;
    let calls = 0;
    const events: GpuEvent[] = [];
    const result = await runImageTo3d(policy, approval, photo, {
      signal: abort.signal,
      now: () => now,
      wait: async ms => { now += ms; },
      reserve: line => (reserved = line === approval.line && mode !== 'budget'),
      readSecret: async ref => {
        if (mode === 'secret') throw new Error(key);
        return ref === policy.secretRef ? key : null;
      },
      record: event => {
        events.push(event);
        ctx.recorder.event('runpod-gpu.' + event.kind, { ...event });
      },
      fetch: Object.assign(async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
        calls++;
        if (new Headers(init?.headers).get('authorization') !== 'Bearer ' + key) return new Response(null, { status: 401 });
        if (String(input) === policy.mcpUrl) {
          const rpc = JSON.parse(String(init?.body));
          if (rpc.method === 'notifications/initialized') return new Response(null, { status: 202 });
          let body: unknown;
          if (rpc.method === 'initialize') {
            body = { protocolVersion: rpc.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'runpod', version: 'fixture' } };
          } else if (rpc.params?.name === 'get-endpoint' && rpc.params.arguments.id === approval.endpoint) {
            body = { structuredContent: {
              id: approval.endpoint, type: 'QUEUE', image: approval.workerImage, flashboot: 'OFF',
              workers: { min: 0, max: 1, idleTimeout: 5, initTimeout: 60 },
              gpu: { count: 1, pools: ['sim-pool'] },
            } };
          } else if (rpc.params?.name === 'list-gpu-types') {
            body = { structuredContent: { gpus: [{ pool: 'sim-pool', id: 'sim-card', price: { serverless: 0.36 } }] } };
          } else return new Response(null, { status: 400 });
          return Response.json({ jsonrpc: '2.0', id: rpc.id, result: body });
        }
        const path = String(input).replace(policy.serverlessUrl + approval.endpoint + '/', '');
        if (path === 'health') return Response.json({ workers: { idle: 0, running: Number(live) }, jobs: { inQueue: 0, inProgress: Number(live) } });
        if (path === 'run' && reserved) {
          sentPhoto = JSON.parse(String(init?.body)).input.image_base64 === photo;
          live = true;
          job = 'sim-job';
          if (mode === 'stop' || mode === 'unconfirmed') abort.abort();
          return Response.json({ id: job, status: 'IN_QUEUE' });
        }
        if (path === 'cancel/' + job && mode !== 'unconfirmed') {
          live = false;
          canceled = true;
          return Response.json({ status: 'CANCELLED' });
        }
        if (path === 'status/' + job) {
          if (canceled) return Response.json({ status: 'CANCELLED' });
          live = false;
          return Response.json({ status: 'COMPLETED', executionTime: 6300, output: { modelUrl } });
        }
        return new Response(null, { status: 503 });
      }, { preconnect: () => {} }),
    });
    const has = (kind: GpuEvent['kind']) => events.some(event => event.kind === kind);
    const failure = !result.ok && result.reason;
    const safe = !JSON.stringify({ result, events }).includes(key);
    const connected = has('external-mcp') && has('guardian-reserved') && sentPhoto;
    const submitted = events.findIndex(event => event.kind === 'submitted');
    const drained = submitted >= 0 && events.slice(submitted + 1).some(event => event.kind === 'workers-drained') && !live;
    const pass = mode === 'complete'
      ? connected && drained && result.ok && result.modelUrl === modelUrl
        && events.some(event => event.kind === 'receipt' && event.executionSeconds === 7 && event.estimatedMicros === 700)
      : mode === 'stop'
        ? connected && canceled && drained && has('guardian-stop') && failure === 'stopped'
        : mode === 'unconfirmed'
          ? connected && live && !has('receipt') && has('guardian-stop') && failure === 'unconfirmed'
          : mode === 'budget'
            ? !job && !reserved && failure === 'budget'
            : calls === 0 && failure === 'secret';
    return pass && safe ? { ok: true } : { ok: false, reason: 'runpod-done-when', diff: 'Missing or inconsistent guardian and provider evidence' };
  },
}));
