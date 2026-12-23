import assert from 'node:assert/strict';
import { Database } from 'bun:sqlite';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createRecipeStore, runWithRecipe, type RecipeDriver } from '../../../graph-runner/capability-providers/computer-use-recipe.js';
import { parseScreenRecordings, recordedBrainHost } from '../../../graph-v2/play/screen-recording.js';
import { createDevProxyRuntimeRef } from '../../../nexus/api/admin-dev-proxy.js';
import { NexusEventBus } from '../../../nexus/api/event-bus.js';
import { routeRequest, type NexusHttpServerOpts } from '../../../nexus/api/http-server.js';
import { OUTPUT_CARD_ACTION_PATH } from '../../../nexus/api/output-card-handler.js';
import { createNexusState } from '../../../nexus/state/state.js';
import { TabRegistry } from '../../../nexus/state/tab-registry.js';
import { replayOutputCard, runOutputFirstCard } from '../../../rtcu/output-first-card.js';
import { renderRunTrace } from '../../../rtcu/run-trace.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'COREFIX-49345-2';
const OWNER = 'sim-owner-bearer';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'Mask-blocked replay blocks duplicate replay while allowing separate recapture with reinforced frame on the same run',
  async run(ctx) {
    try {
      const root = ctx.universeRoot;
      const run = `corefix-2-${ctx.engine}-${ctx.seed}`;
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
      const clicks: string[] = [];
      const driver: RecipeDriver = {
        mode: 'dry-run',
        async observe() {
          return { app, title, elements: [{ layer: 'ax', role: 'button', name: 'Display', box: { x: 110, y: 38, w: 20, h: 20 } }] };
        },
        async perform(line) { clicks.push(line); title = 'Display'; },
      };
      const learned = await runWithRecipe({ goal: card.title, target_app: card.app }, {
        store, driver, scenario: run, now: Date.now, planner: async () => ({ ok: true, lines: recording.lines }),
      });
      assert.ok(learned.recipeSaved && learned.recipe);
      title = 'Settings';

      const unmaskedFrame = {
        app, width: 1, height: 1, pixels: new Uint8Array(4).fill(255),
        regions: [{ kind: 'field', role: 'password', rect: [0, 0, 1, 1] }],
      } as const;
      const reinforcedFrame = {
        app, width: 1, height: 1, pixels: new Uint8Array(4),
        regions: [{ kind: 'field', role: 'password', rect: [0, 0, 1, 1] }],
      } as const;

      const first = await replayOutputCard(root, card, {
        storeDir, store, driver, recording, seed: ctx.seed, motionFrame: unmaskedFrame,
      });
      assert.equal(first.captureBlocked, true);
      assert.equal(clicks.length, 2);

      // Duplicate replay must still be rejected.
      await assert.rejects(replayOutputCard(root, card, {
        storeDir, store, driver, recording, seed: ctx.seed, motionFrame: reinforcedFrame,
      }), /already been replayed/);
      assert.equal(clicks.length, 2);

      // Separate recapture with reinforced frame succeeds through the real HTTP route on the same run.
      const state = createNexusState({ nexusVersion: 'sim', phase: 'test' });
      const opts = {
        state,
        registry: new TabRegistry(state),
        eventBus: new NexusEventBus(),
        metaApi: { bearerToken: OWNER, noAuth: false },
        outputCardRoot: root,
        outputCardActionDeps: {
          replay: () => ({
            storeDir, store, driver, recording, seed: ctx.seed, motionFrame: reinforcedFrame,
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

      const recaptureRes = await post({ recapture: true, runId: run });
      assert.equal(recaptureRes.status, 200);
      const recaptureBody = await recaptureRes.json() as { runId: string; captureBlocked: boolean };
      assert.equal(recaptureBody.runId, run);
      assert.equal(recaptureBody.captureBlocked, false);
      // Recapture must not re-run the recipe or Play.
      assert.equal(clicks.length, 2);

      // Second recapture after clearing is rejected.
      const dupRecapture = await post({ recapture: true, runId: run });
      assert.equal(dupRecapture.status, 409);

      const db = new Database(join(root, 'recipe-ledger.sqlite'), { readonly: true });
      try {
        const rows = db.query<{ kind: string; detail: string }, [string]>(
          'SELECT kind, detail FROM recipe_ledger WHERE run_id=? ORDER BY rowid',
        ).all(run);
        assert.ok(rows.some(r => r.kind === 'motion-mask' && r.detail === 'replay'));
        assert.ok(rows.some(r => r.kind === 'motion-mask' && r.detail === 'recapture'));
      } finally { db.close(); }

      const trace = renderRunTrace(run, root);
      assert.match(trace, /Capture blocked/);
      assert.match(trace, /Capture cleared/);

      ctx.recorder.event('corefix.2.recapture.ok', { runId: run });
      return { ok: true };
    } catch (error) {
      return simWorldFailure(error instanceof Error ? error.message : String(error), 'Mask-reinforced recapture failed');
    }
  },
}];
