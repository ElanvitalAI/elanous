import assert from 'node:assert/strict';
import { Database } from 'bun:sqlite';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createRecipeStore, runWithRecipe, type RecipeDriver } from '../../../graph-runner/capability-providers/computer-use-recipe.js';
import { readPlay } from '../../../graph-v2/play/play.js';
import { parseScreenRecordings, recordedBrainHost } from '../../../graph-v2/play/screen-recording.js';
import { createDevProxyRuntimeRef } from '../../../nexus/api/admin-dev-proxy.js';
import { NexusEventBus } from '../../../nexus/api/event-bus.js';
import { routeRequest, type NexusHttpServerOpts } from '../../../nexus/api/http-server.js';
import { OUTPUT_CARD_ACTION_PATH } from '../../../nexus/api/output-card-handler.js';
import { createNexusState } from '../../../nexus/state/state.js';
import { TabRegistry } from '../../../nexus/state/tab-registry.js';
import { runOutputFirstCard } from '../../../rtcu/output-first-card.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'COREFIX-49345-1';
const OWNER = 'sim-owner-bearer';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'Explicit card replay reaches replayOutputCard through POST /v1/rtcu/output-card/action while doors stay drafts-only',
  async run(ctx) {
    try {
      const root = ctx.universeRoot;
      const run = `corefix-1-${ctx.engine}-${ctx.seed}`;
      const ref = { graph: id, run, node: 'hand' };
      const [settings] = parseScreenRecordings(readFileSync(join(import.meta.dir,
        '../../../graph-v2/play/fixtures/weave-screen-action.screen.json'), 'utf8'));
      const recording = { ...settings!, id: run, lines: [settings!.lines[0]!.split(' #')[0]!] };
      const app = recording.targetApp;
      const { host } = recordedBrainHost(recording);
      const card = await runOutputFirstCard({ say: 'Open display settings', app }, ref, { host, focus: { current: () => app } });
      assert.equal(card.status, 'done');

      const storeDir = join(root, 'recipes');
      const store = createRecipeStore(storeDir, `scene-${ctx.seed}-${'k'.repeat(32)}`);
      let title = 'Settings';
      const driver: RecipeDriver = {
        mode: 'dry-run',
        async observe() {
          return { app, title, elements: [{ layer: 'ax', role: 'button', name: 'Display', box: { x: 110, y: 38, w: 20, h: 20 } }] };
        },
        async perform() { title = 'Display'; },
      };
      const learned = await runWithRecipe({ goal: card.title, target_app: card.app }, {
        store, driver, scenario: run, now: Date.now, planner: async () => ({ ok: true, lines: recording.lines }),
      });
      assert.ok(learned.recipeSaved && learned.recipe);
      title = 'Settings';

      const state = createNexusState({ nexusVersion: 'sim', phase: 'test' });
      const opts = {
        state,
        registry: new TabRegistry(state),
        eventBus: new NexusEventBus(),
        metaApi: { bearerToken: OWNER, noAuth: false },
        outputCardRoot: root,
        outputCardActionDeps: {
          replay: () => ({
            storeDir,
            store,
            driver,
            recording,
            seed: ctx.seed,
            motionFrame: { app, width: 1, height: 1, pixels: new Uint8Array(4), regions: [] },
          }),
        },
      } as NexusHttpServerOpts;
      const proxy = createDevProxyRuntimeRef();
      const post = async (event: unknown) => {
        const req = new Request(`https://nexus.test.invalid${OUTPUT_CARD_ACTION_PATH}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${OWNER}` },
          body: JSON.stringify({ card, event }),
        });
        return (await routeRequest(req, opts, {} as Parameters<typeof routeRequest>[2], null, proxy)) ?? new Response(null, { status: 404 });
      };

      // Doors remain drafts-only: clicking a door must not run replay or Weave Play.
      const doorRes = await post({ door: 'recipe', runId: run });
      assert.equal(doorRes.status, 200);
      assert.equal(readPlay(root, `${run}-play`), undefined);

      // Explicit replay action runs replayOutputCard through the real HTTP route.
      const replayRes = await post({ replay: true, runId: run });
      assert.equal(replayRes.status, 200);
      const body = await replayRes.json() as { runId: string; playId: string; captureBlocked: boolean };
      assert.equal(body.runId, run);
      assert.equal(body.playId, `${run}-play`);
      assert.equal(body.captureBlocked, false);
      assert.equal(readPlay(root, `${run}-play`)?.status, 'done');

      // Duplicate replay through the same entry point is refused.
      const dupRes = await post({ replay: true, runId: run });
      assert.equal(dupRes.status, 409);

      const db = new Database(join(root, 'recipe-ledger.sqlite'), { readonly: true });
      try {
        const replayKinds = db.query<{ kind: string }, [string]>(
          "SELECT kind FROM recipe_ledger WHERE run_id=? AND detail='replay' ORDER BY rowid",
        ).all(run).map(r => r.kind);
        assert.ok(replayKinds.includes('card') && replayKinds.includes('recipe') && replayKinds.includes('weave'));
      } finally { db.close(); }

      ctx.recorder.event('corefix.1.replay.wired', { runId: run });
      return { ok: true };
    } catch (error) {
      return simWorldFailure(error instanceof Error ? error.message : String(error), 'Explicit card replay not wired');
    }
  },
}];
