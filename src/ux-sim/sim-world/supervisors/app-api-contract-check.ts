import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadNexusAppHost } from '../../../nexus/apps/app-host.js';
import { createAppSiteDeployRoute } from '../../../nexus/apps/app-site-deploy.js';
import { runAppSimulation } from '../../../nexus/apps/app-simulation-runner.js';
import { checkCompleteAppApiMatrix, checkRecordedAppApiCalls, type RecordedAppApiCall } from '../../../nexus/apps/app-api-contract-check.js';
import { createFakeAppDbWorld } from '../../fake-app-db-world.js';
import type { AppManifest } from '../../../nexus/apps/app-contract.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'APP-API-CONTRACT-CHECK',
  title: 'Detect breaking app API response changes',
  async run(ctx) {
    const base: AppManifest = { apiVersion: 'elanous.app/v0', slug: 'demo', title: 'Demo',
      roles: { owner: { via: 'nexus-session' } },
      actions: { summarize: { builtin: 'summarize', output: { text: 'text' } } } };
    const scenario = { name: 'version-check', steps: [], expect: [] };
    const execute = async () => ({ result: { runId: 'r', events: [{ kind: 'app.sim.step' as const, appId: 'demo', runId: 'r', ts: 1, data: { step: 'check', message: 'checked', receiptId: 'receipt' } }],
      receipts: [{ id: 'receipt', appId: 'demo', runId: 'r', outcome: 'passed' as const, summary: 'checked' }] },
      evidence: { events: [], tableRows: {}, screenText: '', apiCalls: [
        { method: 'POST', path: '/actions/summarize', role: 'owner', status: 200, response: { ok: true, text: 'summary' } },
        { method: 'POST', path: '/actions/summarize', role: 'anon', status: 401, response: { error: 'unauthorized' } },
        { method: 'POST', path: '/actions/summarize', role: '__undeclared_role__', status: 403, response: { error: 'forbidden' } },
      ] },
      networkSandboxEstablished: true, externalNetworkEvents: [] });
    const intact = await runAppSimulation({ appSlug: 'demo', scenarios: [scenario], contractManifest: base, previousContractManifest: base }, execute);
    const removed: AppManifest = { ...base, actions: { summarize: { builtin: 'summarize', output: {} } } };
    const broken = await runAppSimulation({ appSlug: 'demo', scenarios: [scenario], contractManifest: removed, previousContractManifest: base }, execute);
    ctx.recorder.event('app.api.version', { intact: intact.passed, removed: broken.passed });
    if (intact.passed !== true || broken.passed !== false || broken.scenarios[0]?.apiContractCheck?.mismatches[0]?.reason !== 'field-removed') {
      return simWorldFailure('breaking response field removal must fail the simulation', 'version-change');
    }
    const rpc: AppManifest = { apiVersion: 'elanous.app/v0', slug: 'sim-contract', title: 'Simulation contract',
      tables: { notes: { columns: { id: { type: 'int', primary: true } } } },
      roles: { owner: { via: 'nexus-session' }, viewer: { via: 'share-link' } },
      rpc: { lookup: { sql: 'SELECT id FROM notes WHERE id = :id', params: { id: { type: 'int' } }, allow: ['owner'] } } };
    const world = createFakeAppDbWorld([rpc]);
    try {
      const rows = world.rpc('sim-contract', 'lookup', { id: 1 }, 'owner');
      let denied = false;
      let injectionDenied = false;
      try { world.rpc('sim-contract', 'lookup', { id: 1 }, 'viewer'); }
      catch (error) { denied = error instanceof Error && error.message === 'app role is not allowed'; }
      try { world.rpc('sim-contract', 'lookup', { id: '1 OR 1=1' }, 'owner'); }
      catch { injectionDenied = true; }
      const call = { method: 'POST', path: '/rpc/lookup', role: 'owner', status: 200, response: { rows } };
      const valid = checkRecordedAppApiCalls(rpc, [call]);
      const invalid = checkRecordedAppApiCalls(rpc, [{ ...call, response: { rows: 'bad' } }]);
      ctx.recorder.event('app.api.sim-db', { rows: rows.length, denied, injectionDenied, valid: valid.ok, invalid: invalid.ok });
      if (rows.length !== 0 || denied !== true || injectionDenied !== true || world.changes().length !== 0)
        return simWorldFailure('simulated roles and injection rejection must hold', 'sim-db');
      if (valid.ok !== true || invalid.ok !== false || invalid.mismatches[0]?.reason !== 'response-type')
        return simWorldFailure('simulated response schema drift must fail', 'sim-schema');
      const unauthorized = { ...call, role: 'viewer', status: 401, response: { error: 'unauthorized' } };
      if (checkRecordedAppApiCalls(rpc, [unauthorized]).ok !== true
        || checkRecordedAppApiCalls(rpc, [{ ...unauthorized, status: 500 }]).ok !== false
        || checkRecordedAppApiCalls(rpc, [{ ...call, status: 401 }]).ok !== false)
        return simWorldFailure('401 is a denial only for a denied role', 'denial-status');
    } finally { world.close(); }

    let published = false;
    const deploy = createAppSiteDeployRoute({
      configuredPublicUserId: 'alice',
      resolveOwner: async () => ({ memberId: 'm1', userSlug: 'alice', plan: 'free', entitlements: {} }),
      verifySimulationReceipt: async () => true,
      createFromTemplate: async () => ({ appRoot: ctx.universeRoot }),
      build: async () => ({ appRoot: ctx.universeRoot, verifyText: 'fixture' }),
      publish: async () => { published = true; },
      verify: async () => ({ status: 200, body: 'fixture' }),
    });
    const deployment = await deploy(new Request('http://localhost/v1/apps/demo/deploy', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ templateId: 'test', simulationReceipt: 'passed' }),
    }));
    ctx.recorder.event('app.api.deploy-gate', { status: deployment?.status, published });
    if (deployment?.status !== 403 || published) return simWorldFailure('simulation alone must not authorize deployment', 'deploy-gate');

    const appRoot = join(ctx.universeRoot, 'contract-apps');
    const appDir = join(appRoot, 'sim-contract');
    mkdirSync(join(appDir, 'out'), { recursive: true });
    writeFileSync(join(appDir, 'out', 'index.html'), '<main>test</main>');
    writeFileSync(join(appDir, 'app.yaml'), JSON.stringify({ ...rpc, frontend: { kind: 'static-export', out: 'out' } }));
    const loaded = loadNexusAppHost(appRoot, undefined, {
      dir: join(ctx.universeRoot, 'contract-auth'), databaseDirectory: join(ctx.universeRoot, 'contract-db'),
      key: 'sim-only-app-contract-test-signing-key-32-bytes',
    });
    try {
      if (loaded.issues.length !== 0) return simWorldFailure('real app host fixture must mount', 'host-mount');
      const session = loaded.appHost.issueOwnerSession('sim-contract', 'owner-1').sessionToken;
      const invitation = loaded.appHost.issueInvitation('sim-contract', 'owner-1', undefined, 'viewer');
      const accepted = await loaded.appHost.handle(new Request(`http://sim-contract.app.localhost/__auth/accept?token=${encodeURIComponent(invitation.token)}`, {
        headers: { host: 'sim-contract.app.localhost' },
      }));
      const viewer = accepted?.headers.get('set-cookie')?.split(';', 1)[0];
      if (accepted?.status !== 303 || !viewer) return simWorldFailure('viewer session must be issued', 'host-session');
      const collectCalls = async (): Promise<RecordedAppApiCall[]> => {
        const calls: RecordedAppApiCall[] = [];
        for (const [role, cookie] of [
          ['owner', `__Host-app-session=${session}`], ['viewer', viewer],
          ['anon', undefined], ['__undeclared_role__', '__Host-app-session=invalid'],
        ] as const) {
          const response = await loaded.appHost.handle(new Request('http://sim-contract.app.localhost/rpc/lookup', {
            method: 'POST', headers: { host: 'sim-contract.app.localhost', origin: 'http://sim-contract.app.localhost',
              'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
            body: JSON.stringify({ params: { id: 1 } }),
          }));
          if (!response) throw new Error('host must handle RPC');
          calls.push({ method: 'POST', path: '/rpc/lookup', role, status: response.status, response: await response.json() });
        }
        return calls;
      };
      const calls = await collectCalls();
      const matrix = checkCompleteAppApiMatrix(rpc, calls);
      ctx.recorder.event('app.api.host-matrix', { statuses: calls.map(call => call.status), ok: matrix.ok });
      if (calls.map(call => call.status).join(',') !== '200,403,401,401' || !matrix.ok
        || checkCompleteAppApiMatrix(rpc, calls.slice(1)).ok)
        return simWorldFailure('real host role matrix must be complete and conform', 'host-matrix');
      const statuses: number[] = [];
      for (const cookie of [`__Host-app-session=${session}`, undefined]) {
        const response = await loaded.appHost.handle(new Request('http://sim-contract.app.localhost/rpc/lookup', {
          method: 'POST', headers: { host: 'sim-contract.app.localhost', origin: 'http://sim-contract.app.localhost',
            'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
          body: JSON.stringify({ params: { id: '1 OR 1=1' } }),
        }));
        statuses.push(response?.status ?? 0);
      }
      ctx.recorder.event('app.api.host-injection', { statuses });
      if (statuses[0] !== 400 || statuses[1] !== 401)
        return simWorldFailure('real host must reject injection and anonymous requests', 'host-injection');
      const wrongSchema = calls.map(call => call.role === 'owner' ? { ...call, response: { rows: 'bad' } } : call);
      const removedRpc: AppManifest = { ...rpc, rpc: {} };
      const versionCheck = checkCompleteAppApiMatrix(removedRpc, [], rpc);
      if (checkCompleteAppApiMatrix(rpc, wrongSchema).ok || !versionCheck.receipt.mismatches.some(mismatch => mismatch.reason === 'route-removed'))
        return simWorldFailure('real host schema mismatch and removed RPC must fail', 'host-drift');
      let realPublished = false;
      const realDeploy = createAppSiteDeployRoute({
        configuredPublicUserId: 'alice',
        resolveOwner: async () => ({ memberId: 'm1', userSlug: 'alice', plan: 'free', entitlements: {} }),
        createFromTemplate: async () => ({ appRoot: appDir }),
        build: async () => ({ appRoot: join(appDir, 'out'), verifyText: 'fixture' }),
        verifyRealHostContract: async () => checkCompleteAppApiMatrix(rpc, await collectCalls()).ok,
        publish: async () => { realPublished = true; },
        verify: async () => ({ status: 200, body: 'fixture' }),
      });
      const realResult = await realDeploy(new Request('http://localhost/v1/apps/sim-contract/deploy', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ templateId: 'test' }),
      }));
      ctx.recorder.event('app.api.real-deploy-gate', { status: realResult?.status, published: realPublished });
      if (realResult?.status !== 200 || !realPublished)
        return simWorldFailure('real host contract must authorize deployment', 'real-deploy-gate');
    } finally { loaded.appHost.close(); }
    return { ok: true };
  },
}];
