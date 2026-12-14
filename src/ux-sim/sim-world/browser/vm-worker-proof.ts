// PTY-BROWSER-TIERS-2: exercise the existing VM shim and worker contract in an isolated universe.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { createCloudHttpDriver } from '../../../nexus/worker-registry/browser-drivers.js';
import { createBrowserLedger, parseBrowserWorkerPolicy, runBrowserTask } from '../../../nexus/worker-registry/browser-providers.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import type { SimWorldScenario } from '../types.js';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const frame = Buffer.from('live vm frame');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'VM-WORKER-PROOF',
  title: 'VM browser worker returns text screenshot and watch frame',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'vm-worker-'));
    try {
      const store = new WorkerRegistryStore(join(root, 'workers.sqlite'));
      const ledger = createBrowserLedger(join(root, 'ledger'));
      const previewPath = join(root, 'preview.png');
      const frames: string[] = [];
      const token = 'sim-vm-token';
      const violations: string[] = [];
      // A strict VM shim: it answers only the documented contract (POST /v1/tasks with a JSON {url} body · GET /v1/tasks/<id>
      // with the bearer token). Anything else is a violation and fails the task, so a driver that drifts from the contract fails here.
      function vmShim(id: string, text: string, mutate?: (url: string, init: RequestInit) => [string, RequestInit]) {
        let polls = 0;
        return async (rawUrl: string, rawInit: RequestInit = {}): Promise<Response> => {
          const [url, init] = mutate ? mutate(rawUrl, rawInit) : [rawUrl, rawInit];
          const method = (init.method ?? 'GET').toUpperCase();
          const headers = new Headers(init.headers);
          const refuse = (why: string) => { violations.push(`${id}: ${why}`); return Response.json({ status: 'failed', error: `contract violation: ${why}` }); };
          if (headers.get('authorization') !== `Bearer ${token}`) return refuse(`${method} ${url} without the bearer token`);
          if (url === 'http://vm.test/v1/tasks') {
            if (method !== 'POST') return refuse(`${method} on /v1/tasks`);
            if (headers.get('content-type') !== 'application/json') return refuse('task create without a JSON content type');
            const body = JSON.parse(String(init.body ?? '{}')) as { url?: unknown };
            if (body.url !== 'https://example.test/') return refuse(`task create for ${String(body.url)}`);
            return Response.json({ id });
          }
          if (url === `http://vm.test/v1/tasks/${encodeURIComponent(id)}`) {
            if (method !== 'GET') return refuse(`${method} on the task poll`);
            if (++polls === 1) return Response.json({ status: 'running', frameB64: frame.toString('base64') });
            return Response.json({ status: 'done', result: { url: 'https://example.test/', title: 'VM page', text, screenshotB64: png.toString('base64') } });
          }
          if (url === `http://vm.test/v1/tasks/${encodeURIComponent(id)}/stop` && method === 'POST') return Response.json({});
          return refuse(`${method} ${url}`);
        };
      }
      async function run(id: string, text: string, failRead = false, mutate?: (url: string, init: RequestInit) => [string, RequestInit]) {
        const vm = createCloudHttpDriver({ provider: 'vm', endpoint: 'http://vm.test', token, pollMs: 0, sleep: async () => {},
          fetchImpl: vmShim(id, text, mutate) });
        return runBrowserTask({ store, ledger, policy: parseBrowserWorkerPolicy(), url: 'https://example.test/', command: 'browser vm',
          drivers: { vm }, provider: 'vm', runId: id, injection: failRead ? { failRead: 'every' } : {},
          preview: { path: previewPath, ready: () => frames.push(readFileSync(previewPath).toString('base64')) } });
      }
      const success = await run('success', 'VM page text');
      const successFrames = [...frames];
      const failure = await run('read-failure', 'unused', true);
      const empty = await run('empty-page', '');
      const contractOk = [...violations];
      // Drifted drivers (simulated at the HTTP boundary): a wrong poll id and a wrong create method must both fail the task.
      const wrongId = await run('wrong-id', 'unused', false, (url, init) => [url.replace(/\/v1\/tasks\/wrong-id$/u, '/v1/tasks/other-task'), init]);
      const wrongMethod = await run('wrong-method', 'unused', false, (url, init) => [url, url.endsWith('/v1/tasks') ? { ...init, method: 'PUT' } : init]);
      const checks = [
        { reason: 'successful worker state', got: [success.ok, success.provider, success.workerState, success.textHead], want: [true, 'vm', 'done', 'VM page text'] },
        { reason: 'screenshot bytes', got: success.screenshotPath && readFileSync(success.screenshotPath).toString('base64'), want: png.toString('base64') },
        { reason: 'live and final frames', got: successFrames, want: [frame.toString('base64'), png.toString('base64')] },
        { reason: 'read failure must terminate with read-failed friction', got: [failure.ok, failure.friction.some(f => f.code === 'read-failed')], want: [false, true] },
        { reason: 'empty page must terminate normally', got: [empty.ok, empty.workerState, empty.textChars], want: [true, 'done', 0] },
        { reason: 'the driver speaks the VM HTTP contract (method · body · poll path · bearer token)', got: contractOk, want: [] },
        { reason: 'a wrong poll task id fails the task', got: [wrongId.ok, violations.some(v => v.startsWith('wrong-id: GET http://vm.test/v1/tasks/other-task'))], want: [false, true] },
        { reason: 'a wrong create method fails the task', got: [wrongMethod.ok, violations.includes('wrong-method: PUT on /v1/tasks')], want: [false, true] },
        { reason: 'all runs recorded', got: ledger.readRuns().map(r => r.runId), want: ['success', 'read-failure', 'empty-page', 'wrong-id', 'wrong-method'] },
      ];
      for (const check of checks) ctx.recorder.event('done-when', { ...check, pass: JSON.stringify(check.got) === JSON.stringify(check.want) });
      const failed = checks.find(c => JSON.stringify(c.got) !== JSON.stringify(c.want));
      return failed ? { ok: false, reason: failed.reason, diff: JSON.stringify({ got: failed.got, want: failed.want }) } : { ok: true };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
