// APPS-FREE-LIMITS-LOCAL — the owner card carries local plan facts into the real publication door.
import { strict as assert } from 'node:assert';
import { join } from 'node:path';
import { createInstantAppStore } from '../../../instant-apps/store.js';
import { instantAppsPolicy } from '../../../instant-apps/abilities.js';
import { handleMyApps } from '../../../app-card/routes.js';
import type { AppLifecycleSnapshot } from '../../../nexus/apps/app-lifecycle-ledger.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const FREE_SLOTS_USED = 2; // source: 내부 문서 `FREE-MEMBERSHIP` §1a (free website allowance is two in this plan policy)
const FREE_SLOTS_MAX = 2; // source: graphs/policies/member-app-plan.yaml

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'APPS-FREE-LIMITS-LOCAL',
  title: 'A third app shows two used slots and choices before confirmation',
  async run(ctx) {
    try {
      const root = join(ctx.universeRoot, 'apps');
      const store = createInstantAppStore(join(root, 'instant-apps'), instantAppsPolicy());
      assert.equal(store.save('first', 'First app', '<html>first</html>').ok, true);
      assert.equal(store.save('second', 'Second app', '<html>second</html>').ok, true);
      assert.equal(store.save('third', 'Third app', '<html>third</html>').ok, true);
      store.preview('third', '<html>third preview</html>', 1);

      // Fake only the outside world: two existing member apps are lifecycle records; no server plan answer is returned.
      const lifecycle = (appId: string): AppLifecycleSnapshot => ({
        appId, status: 'live', currentVersion: 'v1', previousVersion: null, latestReceiptId: null, eventCount: 1,
        latestEvent: { id: `${appId}-created`, appId, action: 'created', environment: 'live', actor: 'user', outcome: 'succeeded', occurredAt: '2027-01-01T00:00:00.000Z' },
      });
      const source = {
        root,
        host: { slugs: [], getManifest: () => undefined },
        lifecycles: () => [lifecycle('first'), lifecycle('second')],
        versions: () => ({ list: () => [], close: () => {} }),
        planUsage: () => null,
        localPlanUsage: () => ({ appSlotsUsed: FREE_SLOTS_USED, appSlotsMax: FREE_SLOTS_MAX }),
      };
      const response = await handleMyApps(new Request('http://localhost/v1/my-apps/page%3Athird'), source as never);
      assert.equal(response.status, 200, 'the real owner-card route must answer before confirmation');
      const body = await response.json() as { app?: { state: string; planLines?: Array<{ id: string; text: string; source: string }> } };
      assert.equal(body.app?.state, 'preview', 'the third app remains a preview until confirmation');
      const lines = body.app?.planLines ?? [];
      const slots = lines.find(line => line.id === 'app-slots');
      assert.ok(slots?.text.includes('공개 앱 2개 중 2개 사용'), `expected two used slots, observed ${slots?.text ?? 'missing app-slots line'}`);
      assert.equal(slots?.source, 'this computer');
      assert.ok(slots?.text.includes('서버 확인하지 못함'), `expected server-unavailable source, observed ${slots?.text ?? 'missing app-slots line'}`);
      const choice = lines.find(line => line.id === 'publication-choice');
      assert.ok(choice?.text.includes('기존 앱을 비공개') && choice.text.includes('링크로 게시') && choice.text.includes('유료로 이어 쓰기'), `expected choices, observed ${choice?.text ?? 'missing publication-choice line'}`);
      assert.equal(lines.some(line => line.id === 'storage'), true, 'storage is shown before confirmation');
      assert.equal(lines.some(line => line.id === 'monthly-downloads'), true, 'monthly download usage is shown before confirmation');
      ctx.recorder.event('publication-card', { app: 'third', slots: FREE_SLOTS_USED, choice: 'shown-before-confirmation', readOnly: true });
      return { ok: true };
    } catch (error) {
      return simWorldFailure(error instanceof Error ? error.message : String(error));
    }
  },
}];
