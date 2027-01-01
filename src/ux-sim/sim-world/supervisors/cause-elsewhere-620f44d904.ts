import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createAppSiteDeployRoute } from '../../../nexus/apps/app-site-deploy.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CAUSE-ELSEWHERE-620F44D904',
  title: 'Existing deployment fixtures and the real-host verifier',
  async run(ctx) {
    const suite = spawnSync(process.execPath, ['test', 'src/nexus/apps/app-site-deploy.test.ts'], { encoding: 'utf8' });
    if (suite.status !== 0 || !suite.stderr.includes('10 pass') || !suite.stderr.includes('0 fail')) {
      return { ok: false, diff: `C1/E1 deployment suite failed: ${suite.error ?? suite.stderr}` };
    }
    const source = join(ctx.universeRoot, 'coffee-orders');
    mkdirSync(source, { recursive: true });
    writeFileSync(join(source, 'app.yaml'), 'not a valid app manifest');
    let published = false;
    const route = createAppSiteDeployRoute({
      configuredPublicUserId: 'seoul-cafe',
      resolveOwner: async () => ({ appSlug: 'coffee-orders', memberId: 'member-9', userSlug: 'seoul-cafe', plan: 'pro', entitlements: {} }),
      resolveExistingSource: async () => ({ appRoot: source }),
      verifySimulationReceipt: async () => true,
      createFromTemplate: async () => ({ appRoot: source }),
      build: async () => ({ appRoot: source, verifyText: 'coffee' }),
      publish: async () => { published = true; },
      verify: async () => ({ status: 200, body: 'coffee' }),
    });
    const response = await route(new Request('https://api.elanous.ai/v1/apps/coffee-orders/deploy', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sourceMode: 'existing', simulationReceipt: 'rcpt-coffee-1' }),
    }));
    const body = await response?.json();
    if (response?.status !== 403 || JSON.stringify(body) !== '{"error":"real-host-contract-failed"}' || published) {
      return { ok: false, diff: `U1 invalid real-host contract was not refused: ${response?.status} ${JSON.stringify(body)} published=${published}` };
    }
    ctx.recorder.event('deployment.fixtures.real-host', { suite: '10 pass, 0 fail', invalidManifestStatus: response.status, published });
    return { ok: true };
  },
}];
