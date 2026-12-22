import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { readSecret, registerGen3dIpc } from '../../../../apps/desktop/src/booth-studio/gen3d-main.js';
import { gen3dPolicy } from '../../../../apps/desktop/src/booth-studio/gen3d-progress.js';
import { fixtureGlb } from './atelier-engine-runpod.js';
import gen3dPack from '../../../../graphs/policies/booth-studio-gen3d.yaml';
import gpuPolicy from '../../../../graphs/policies/runpod-mcp-gpu.yaml';
import {
  getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir,
} from '../../../elanous-config-dir.js';
import { secretsPath } from '../../../nexus/config/paths.js';
import { fileBackend, setSecretFileSyncHooksForTest } from '../../../nexus/config/secrets/file-backend.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ATELIER-GEN3D-SECRET-VAULT',
  title: 'DPAPI vault authorizes one photo-to-3D job',
  async run(ctx) {
    const root = await mkdtemp(join(ctx.universeRoot, 'gen3d-vault-'));
    const previous = getElanousConfigDirOverride();
    const source = getElanousConfigDirOverrideSource();
    const previousFetch = globalThis.fetch;
    const previousInfo = console.info;
    const previousConfig = process.env.ELANOUS_BOOTH_RUNPOD_CONFIG;
    const controller = new AbortController();
    const key = randomUUID();
    const transform = (bytes: Uint8Array) => Buffer.from(bytes).reverse();
    const dpapi = { available: () => true, protect: transform, unprotect: transform };
    setElanousConfigDir(root);
    setSecretFileSyncHooksForTest({ platform: 'win32', dpapi });
    try {
      await fileBackend.set(randomUUID(), randomUUID());
      await fileBackend.set(gpuPolicy.secretRef, key);
      let calls = 0;
      const reader = {
        available: dpapi.available,
        async unprotect(bytes: Uint8Array) {
          calls++;
          return dpapi.unprotect(bytes);
        },
      };
      const singleRead = await readSecret(gpuPolicy.secretRef, reader) === key && calls === 1; // Source: C1, one protected ref
      const missingRead = await readSecret(randomUUID(), reader) === null && calls === 1; // Source: C1, no further unprotect
      ctx.recorder.event('desktop.vault', { calls, singleRead, missingRead });
      const disk = JSON.parse(await readFile(secretsPath(), 'utf8'));
      const envelope: string = disk.secrets[gpuPolicy.secretRef];
      const approval = {
        line: 'vault-fixture', endpoint: 'vault-endpoint', workerImage: `vault-worker:${gen3dPack.runpod.commercial_worker_tag}`,
        maxSeconds: gen3dPolicy.preview.timeoutS, startupSeconds: Math.ceil(gen3dPolicy.preview.warm[0]),
        maxMicros: gen3dPolicy.budgetMicros,
      };
      const rate = Math.floor(approval.maxMicros / (approval.maxSeconds + approval.startupSeconds + gpuPolicy.idleSeconds));
      const glb = fixtureGlb();
      const glb_gz_b64 = gzipSync(glb).toString('base64');
      const logs: unknown[] = [];
      const progress: unknown[][] = [];
      let jobRequests = 0;
      let invalidAuth = false;
      const mcp = new URL(gpuPolicy.mcpUrl);
      const fetchStub: typeof fetch = Object.assign(async (input: RequestInfo | URL, init?: RequestInit) => {
        const address = new URL(String(input));
        if (new Headers(init?.headers).get('authorization') !== `Bearer ${key}`) {
          invalidAuth = true;
          return new Response(null, { status: 401 }); // Source: HTTP Unauthorized
        }
        if (address.origin === mcp.origin) {
          const request = JSON.parse(String(init?.body));
          if (request.method.startsWith('notifications/')) return new Response(null, { status: 202 }); // Source: MCP notification acknowledgement
          const result = request.method === 'initialize'
            ? { protocolVersion: request.params.protocolVersion, capabilities: {} }
            : request.method === 'tools/list' ? { tools: [] }
              : { structuredContent: request.params.name === 'get-endpoint' ? {
                id: approval.endpoint, type: 'QUEUE', flashboot: 'OFF', image: approval.workerImage,
                workers: { min: 0, max: 1, idleTimeout: gpuPolicy.idleSeconds, initTimeout: approval.startupSeconds },
                gpu: { pools: [gpuPolicy.gpuPool], count: 1 },
              } : { gpus: [{ id: gpuPolicy.gpuType, pool: gpuPolicy.gpuPool, price: { serverless: rate * 3600 / 1_000_000 } }] } }; // Source: RunPod price per hour in USD
          return Response.json({ jsonrpc: '2.0', id: request.id, result });
        }
        if (address.pathname.endsWith('/health')) {
          return Response.json({ workers: { idle: 0, running: 0 }, jobs: { inProgress: 0, inQueue: 0 } });
        }
        if (address.pathname.endsWith('/run') && init?.method === 'POST') {
          jobRequests++;
          return Response.json({ id: 'vault-test-job' });
        }
        if (address.pathname.endsWith('/status/vault-test-job')) {
          return Response.json({
            status: 'COMPLETED', executionTime: approval.maxSeconds * 1000, output: { glb_gz_b64 }, // Source: fixture uses the full approved execution time in milliseconds to leave no budget for a second job
          });
        }
        throw new Error('Unexpected request in RunPod fixture');
      }, { preconnect() {} });
      const configDir = join(root, 'runpod-mcp-gpu');
      await mkdir(configDir);
      const configPath = join(configDir, 'booth-studio.json');
      await writeFile(configPath, JSON.stringify({ approval: { ...approval, microsPerSecond: rate } }));
      process.env.ELANOUS_BOOTH_RUNPOD_CONFIG = configPath;
      globalThis.fetch = fetchStub;
      console.info = (...args) => { logs.push(args); };

      type Listener = Parameters<Parameters<typeof registerGen3dIpc>[0]['handle']>[1];
      const handlers = new Map<string, Listener>();
      const contents = {
        mainFrame: {},
        isDestroyed: () => false,
        send: (...args: unknown[]) => { progress.push(args); },
      };
      registerGen3dIpc({
        handle: (channel, listener) => { handlers.set(channel, listener); },
        removeHandler: channel => { handlers.delete(channel); },
      }, contents, controller.signal, {
        available: dpapi.available,
        protect: async bytes => dpapi.protect(bytes),
        unprotect: async bytes => dpapi.unprotect(bytes),
      });

      const start = handlers.get('elanous:booth3d:start');
      if (!start) return { ok: false, diff: 'generation IPC handler missing' };
      const result = await start({ sender: contents, senderFrame: contents.mainFrame },
        'vault-fixture', Buffer.from(`photo-fixture-${ctx.seed}`));
      const preview = progress.find(([channel, requestId]) =>
        channel === 'elanous:booth3d:progress' && requestId === 'vault-fixture'
      )?.at(-1) as { type?: string; bytes?: Uint8Array } | undefined;
      const observed = JSON.stringify({ logs, progress, result });
      const checks = {
        singleRead, missingRead,
        protectedAtRest: typeof envelope === 'string' && !JSON.stringify(disk).includes(key),
        authorizedJob: !invalidAuth && jobRequests === 1, // Source: scene contract allows one authenticated job submission
        converted: (result as { status?: string })?.status === 'finished' && preview?.type === 'preview-ready'
          && preview.bytes instanceof Uint8Array && Buffer.from(preview.bytes).equals(glb),
        privateOutput: typeof envelope === 'string' && !observed.includes(key) && !observed.includes(envelope),
      };
      ctx.recorder.event('desktop.check', checks);
      const failed = Object.entries(checks).filter(([, passed]) => !passed).map(([name]) => name);
      return failed.length ? { ok: false, diff: failed.join(', ') } : { ok: true };
    } finally {
      controller.abort();
      globalThis.fetch = previousFetch;
      console.info = previousInfo;
      if (previousConfig === undefined) delete process.env.ELANOUS_BOOTH_RUNPOD_CONFIG;
      else process.env.ELANOUS_BOOTH_RUNPOD_CONFIG = previousConfig;
      setSecretFileSyncHooksForTest(null);
      if (previous) setElanousConfigDir(previous, source);
      else resetElanousConfigDir();
      await rm(root, { recursive: true, force: true });
    }
  },
}];
