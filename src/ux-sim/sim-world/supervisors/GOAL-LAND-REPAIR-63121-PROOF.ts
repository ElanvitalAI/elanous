import { strict as assert } from 'node:assert';
import { readFileSync, statSync } from 'node:fs';
import { createBuildLogStore } from '../../../app-run/build-log.js';
import { handleMyApps } from '../../../app-card/routes.js';
import type { AppCardSources } from '../../../app-card/list.js';
import { simWorldScenarios as historyScenes } from '../nexus/apps-build-log-kept-rest-open.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-63121-PROOF',
  title: 'Build history and private version logs work together',
  async run(ctx) {
    const history = await historyScenes[0]!.run(ctx);
    assert.equal(history.ok, true, 'existing graph build history scene failed');
    const store = createBuildLogStore({ root: ctx.universeRoot, appId: 'proof-app', versionId: 'v1', policy: { maxBytes: 512 } });
    store.write({ name: 'build', startedAt: '2026-01-01T00:00:00Z', endedAt: '2026-01-01T00:00:01Z', outcome: 'failed', failingLine: 'FAIL test', checkOutput: 'x'.repeat(3000) + '\nAPI_KEY=sk_test_abcdefghijklmnopqrstuvwx' });
    assert.ok(statSync(store.path).size <= 512);
    assert.equal(readFileSync(store.path, 'utf8').includes('sk_test_abcdefghijklmnopqrstuvwx'), false);
    const source = { root: ctx.universeRoot } as AppCardSources;
    const response = await handleMyApps(new Request('http://localhost/v1/my-apps/proof-app/build-log/v1'), source);
    assert.equal(response.status, 200);
    const body = await response.json() as { log: { versionId: string; outcome: string; cut: boolean; steps: { name: string; outcome: string; failingLine?: string }[] } };
    assert.equal(body.log.versionId, 'v1');
    assert.equal(body.log.outcome, 'failed');
    assert.equal(body.log.cut, true);
    assert.equal(body.log.steps[0]?.name, 'build');
    assert.equal(body.log.steps[0]?.outcome, 'failed');
    assert.equal(body.log.steps[0]?.failingLine, 'FAIL test');
    const missing = await handleMyApps(new Request('http://localhost/v1/my-apps/proof-app/build-log/missing'), source);
    assert.equal(missing.status, 404);
    ctx.recorder.event('build-log-proof', { history: 'recorded', persisted: 'redacted' });
    return { ok: true };
  },
}];
