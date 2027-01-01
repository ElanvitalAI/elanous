// C1: three provider calls and 2 MB sent show on the owner card with their sources; an app that made none shows 0.
import { strict as assert } from 'node:assert';
import { join } from 'node:path';
import { INSTANT_AI_CALL_SOURCE, INSTANT_SENT_SOURCE } from '../../../instant-apps/ai-usage.js';
import { instantAppsPolicy } from '../../../instant-apps/abilities.js';
import { createInstantAppStore } from '../../../instant-apps/store.js';
import { handleInstantApps } from '../../../instant-apps/routes.js';
import { handleMyApps } from '../../../app-card/routes.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const TWO_MB = 2 * 1024 * 1024;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'APPS-COST-ON-CARD-REST-C1',
  title: 'Three AI calls and 2 MB sent show on the card with their sources; none shows 0',
  async run(ctx) {
    try {
      const root = join(ctx.universeRoot, 'apps');
      const policy = { ...instantAppsPolicy(), quickProviders: [] };
      const store = createInstantAppStore(join(root, 'instant-apps'), policy);
      assert.equal(store.save('notes', 'Notes', '<html>notes</html>').ok, true);
      assert.equal(store.save('empty', 'Empty', '<html>empty</html>').ok, true);
      const deps = { policy, answer: async () => 'answer', speak: async () => null };
      const small = JSON.stringify({ text: 'hello' });
      const filler = targetFiller(Buffer.byteLength(small));
      const big = JSON.stringify({ text: filler });
      assert.equal(Buffer.byteLength(big) + Buffer.byteLength(small) * 2, TWO_MB, 'the three requests must send exactly 2 MB');
      for (const body of [small, small, big]) {
        const response = await handleInstantApps(new Request('http://localhost/v1/instant-apps/notes/ask', { method: 'POST', body }), store, deps);
        assert.equal(response.status, 200);
      }
      const source = { root, host: { slugs: [], getManifest: () => undefined }, lifecycles: () => [], versions: () => ({ close() {}, list() { return []; } }) };
      const response = await handleMyApps(new Request('http://localhost/v1/my-apps/page%3Anotes'), source as never);
      assert.equal(response.status, 200);
      const { app } = await response.json() as { app: { title: string; state: string; instantAiUsage?: { calls: number; source: string; since: string; sentBytes: number; sentSource: string; sentLabel: string } } };
      assert.equal(app.title, 'Notes');
      assert.equal(app.state, 'live');
      assert.equal(app.instantAiUsage?.calls, 3, 'three provider calls must be counted');
      assert.equal(app.instantAiUsage?.source, INSTANT_AI_CALL_SOURCE);
      assert.ok(Number.isFinite(Date.parse(app.instantAiUsage!.since)));
      assert.equal(app.instantAiUsage?.sentBytes, TWO_MB, 'sent bytes must be 2 MB');
      assert.equal(app.instantAiUsage?.sentLabel, '2 MB');
      assert.equal(app.instantAiUsage?.sentSource, INSTANT_SENT_SOURCE);
      const empty = await handleMyApps(new Request('http://localhost/v1/my-apps/page%3Aempty'), source as never);
      const emptyCard = (await empty.json() as { app: { instantAiUsage?: { calls: number; sentBytes: number; sentLabel: string; source: string; sentSource: string } } }).app;
      assert.equal(emptyCard.instantAiUsage?.calls, 0, 'an app that made none shows 0 calls');
      assert.equal(emptyCard.instantAiUsage?.sentBytes, 0, 'an app that sent none shows 0');
      assert.equal(emptyCard.instantAiUsage?.sentLabel, '0');
      assert.equal(emptyCard.instantAiUsage?.source, INSTANT_AI_CALL_SOURCE);
      assert.equal(emptyCard.instantAiUsage?.sentSource, INSTANT_SENT_SOURCE);
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.message : String(error)); }
  },
}];

function targetFiller(smallBytes: number): string {
  const wrapper = Buffer.byteLength('{"text":""}');
  const fillerLen = TWO_MB - smallBytes * 2 - wrapper;
  if (fillerLen < 1) throw new Error('2 MB target is smaller than the other requests');
  return 'x'.repeat(fillerLen);
}
