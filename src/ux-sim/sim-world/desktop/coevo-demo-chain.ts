import assert from 'node:assert/strict';
import { Database } from 'bun:sqlite';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createRecipeStore, runWithRecipe, type RecipeDriver } from '../../../graph-runner/capability-providers/computer-use-recipe.js';
import { readPlay } from '../../../graph-v2/play/play.js';
import { parseScreenRecordings, recordedBrainHost } from '../../../graph-v2/play/screen-recording.js';
import { parseShotlist } from '../../../kit/atelier-storyboard/shotlist.js';
import { replayOutputCard, runOutputFirstCard } from '../../../rtcu/output-first-card.js';
import { RECIPE_REPAIRS_FILE, type RecipeRepairRow } from '../../../rtcu/recipe-weave.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'COEVO-DEMO-REHEARSAL-CHAIN';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id, title: 'One spoken request through replay, Play and storyboard, with feedback to the same recipe',
  async run(ctx) {
    const root = ctx.universeRoot;
    const run = `demo-${ctx.engine}-${ctx.seed}`;
    const ref = { graph: id, run, node: 'hand' };
    const [settings] = parseScreenRecordings(readFileSync(join(import.meta.dir,
      '../../../graph-v2/play/fixtures/weave-screen-action.screen.json'), 'utf8'));
    const recording = { ...settings!, id: run, lines: [settings!.lines[0]!.split(' #')[0]!] };
    const app = recording.targetApp;
    const say = 'Open display settings';
    const { host, seen } = recordedBrainHost(recording);
    const card = await runOutputFirstCard({ say, app }, ref, {
      provider: async () => ({ ok: true, outcome: 'done', result: { lines: recording.lines } }),
      host, focus: { current: () => app },
    });
    try {
      assert.equal(card.status, 'done');
      assert.deepEqual(card.ref, ref);
      assert.equal(card.evidence.steps, 1);
      assert.equal(seen.acts, 0);
      const storeDir = join(root, 'recipes');
      const store = createRecipeStore(storeDir, `scene-${ctx.seed}-${'k'.repeat(32)}`);
      let title = 'Settings';
      const clicks: string[] = [];
      const driver: RecipeDriver = {
        mode: 'dry-run',
        async observe() { return { app, title, elements: [
          { layer: 'ax', role: 'button', name: 'Display', box: { x: 110, y: 38, w: 20, h: 20 } },
        ] }; },
        async perform(line) { clicks.push(line); title = 'Display'; },
      };
      const learned = await runWithRecipe({ goal: card.title, target_app: card.app }, {
        store, driver, scenario: run, now: Date.now, planner: async () => ({ ok: true, lines: recording.lines }),
      });
      assert.ok(learned.recipeSaved && learned.recipe);
      title = 'Settings';
      const input = { storeDir, store, driver, recording, seed: ctx.seed,
        motionFrame: { app, width: 1, height: 1, pixels: new Uint8Array(4).fill(255),
          regions: [{ kind: 'field', role: 'password', rect: [0, 0, 1, 1] }] } } as const;
      await assert.rejects(replayOutputCard(root, card, { ...input, recording: { ...recording, id: 'other' } }));
      const result = await replayOutputCard(root, card, input);
      await assert.rejects(replayOutputCard(root, card, input), /already been replayed/);
      assert.deepEqual(clicks, ['click 120 48', 'click 120 48']);
      assert.equal(result.captureBlocked, true);
      assert.equal(result.promotion?.runId, run);
      const db = new Database(join(root, 'recipe-ledger.sqlite'), { readonly: true });
      try {
        const rows = db.query<{graph: string; run_id: string; node: string; kind: string; payload: string}, []>(
          'SELECT * FROM recipe_ledger ORDER BY rowid').all();
        assert.deepEqual(rows.map(r => r.kind), ['card', 'recipe', 'weave', 'video', 'edge-repair', 'motion-mask', 'layer-badge']);
        for (const row of rows) assert.deepEqual([row.graph, row.run_id, row.node], [id, run, ref.node]);
        const [output, replay, weave, video, repairs, mask, badge] = rows.map(row => JSON.parse(row.payload));
        const recipeId = learned.recipe.id;
        assert.equal(output.title, say);
        assert.equal(new URL(output.replay).searchParams.get('run'), run);
        assert.deepEqual(replay, { recipeId, path: 'recipe', modelCalls: 0 });
        assert.deepEqual(weave, { recipeId, playId: `${run}-play`, status: 'done' });
        assert.equal(readPlay(root, weave.playId)?.status, 'done');
        assert.ok(parseShotlist(video).ok);
        assert.equal(video.scenes[0].shots[0].action, `${app} — ${say}`);
        const actual = readFileSync(join(storeDir, RECIPE_REPAIRS_FILE), 'utf8').trim().split('\n')
          .map(line => JSON.parse(line) as RecipeRepairRow);
        assert.ok(actual.length && actual.every(r => r.runId === run && r.recipeId === recipeId && r.suggestion));
        assert.deepEqual(repairs, actual);
        assert.equal(mask.recipeId, recipeId);
        assert.deepEqual(mask.reasons, ['password']);
        assert.deepEqual(badge, { recipeId, badge: 'Promote to API' });
        for (const row of rows) ctx.recorder.event(`demo.${row.kind}`, { runId: run, recipeId });
      } finally { db.close(); }
      return { ok: true };
    } catch (error) { return simWorldFailure(String(error), 'Rehearsal chain incomplete'); }
  },
}];
