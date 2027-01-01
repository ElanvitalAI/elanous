// APPS-ASK-ALWAYS partial evidence: this real route must not put away without approval.
import { strictEqual } from 'node:assert';
import { join } from 'node:path';
import { createInstantAppStore } from '../../../instant-apps/store.js';
import { handleInstantApps } from '../../../instant-apps/routes.js';
import { instantAppsPolicy } from '../../../instant-apps/abilities.js';
import { createAppDeploymentApprovalProvider } from '../../../nexus/apps/app-deployment-approval-intent.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'APPS-ASK-ALWAYS',
  title: 'Put-away refuses without an owner approval gate',
  async run(ctx) {
    const store = createInstantAppStore(join(ctx.universeRoot, 'instant-apps'), { pageBytes: 4096, versions: 3 });
    store.save('example', 'Example', '<!doctype html><html><head><title>t</title></head><body>one</body></html>');
    const deps = { policy: instantAppsPolicy(), answer: async () => '', speak: async () => null };
    let ended = 0;
    const links = { list: () => [{ id: 'link', app: 'example', expiresAt: '2099-01-01' }], make: async () => null, end: () => { ended++; return true; } };
    for (let i = 0; i < 2; i++) {
      const response = await handleInstantApps(new Request('http://example/v1/instant-apps/example/put-away', { method: 'POST', body: '{}' }), store, deps, undefined, links);
      strictEqual(response.status, 403, `expected refusal without owner approval, observed HTTP ${response.status}`);
      strictEqual((await response.json() as { error: string }).error, 'owner-approval-required');
    }
    strictEqual(store.read('example')?.current, 1, 'expected the app to remain present');
    strictEqual(ended, 0, 'expected existing links to remain untouched');

    // A delayed external approval must not revive a question at its expiry boundary.
    let clock = Date.parse('2026-11-16T00:00:00.000Z');
    const approvalId = 'bd7133d2-ea11-4b2d-a14c-b96795f43210';
    const pendingExpiresAt = '2026-11-16T00:05:00.000Z';
    const binding = { memberId: 'member-1', appSlug: 'example', runId: 'run-1',
      deploymentId: 'dyn-6e0ae494-891b-410a-a067-2bfc9127f778', sourceHead: 'a'.repeat(40),
      artifactDigest: 'b'.repeat(64), relayKeyId: '6e0ae494-891b-410a-a067-2bfc9127f778',
      expiresAt: '2026-11-16T01:00:00.000Z' };
    const provider = createAppDeploymentApprovalProvider({ now: () => clock,
      getSession: () => ({ nexusUrl: 'https://api.elanous.ai', appSlug: 'example', sessionToken: 'aps_synthetic' }),
      fetcher: (async () => { clock = Date.parse(pendingExpiresAt); return Response.json({ approvalId, ...binding }); }) as unknown as typeof fetch });
    let refused = false;
    try { await provider.poll(binding, { approvalId, approvalUrl: `https://api.elanous.ai/v1/members/deployment-approvals/${approvalId}`, pendingExpiresAt }); }
    catch (error) { refused = error instanceof Error && error.message === 'DEPLOYMENT_APPROVAL_REFUSED'; }
    strictEqual(refused, true, 'expected expired pending approval to be refused after the response; observed approval');
    return { ok: true };
  },
}];
