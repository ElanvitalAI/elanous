import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { mkdtempSync, rmSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createScreenLedger } from '../../../../apps/desktop/src/computer-use-ledger.js';
import { createRecipeStore, recipeId, recipeKey } from '../../../graph-runner/capability-providers/computer-use-recipe.js';
import { parseShotlist, policy, shots } from '../../../kit/atelier-storyboard/shotlist.js';
import { shootRecipe } from '../../../rtcu/recipe-shoot.js';
import type { MotionStep } from '../../../video-pipeline/onboarding-recording.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COEVO-MOTION-RECIPE-SHOOT',
  title: 'Shoot a signed recipe twice, check subtitles and return a missed mask to the same ledger',
  async run(ctx) {
    // The test preload may place its universe inside the checkout. Shoot into a private external scratch directory.
    const root = mkdtempSync(join(process.platform === 'win32' ? tmpdir() : '/tmp', 'motion-'));
    try {
      const store = createRecipeStore(join(ctx.universeRoot, 'recipes'), crypto.randomUUID());
      const app = 'Notes';
      const goal = 'Preview a note';
      const key = recipeKey(goal, app);
      const titles = ['Library', 'Note', 'Preview'];
      const steps = ['Open', 'Preview'].map((name, i) => ({
        verb: 'click' as const, target: { layer: 'ax' as const, role: 'button', name }, expect: { title: titles[i] },
      }));
      const recipe = { key, goal, target_app: app, steps, revision: 1, done: { title: titles[2] } };
      assert(store.save({ ...recipe, id: recipeId(recipe) }));
      const reasons = ['Open the selected note', 'Check the layout before printing'];
      const seconds = policy.default_seconds;
      const board = parseShotlist({
        shotlist: 1, brief: { goal, seconds, aspect: policy.aspects[0], photo: null, brand: null, locale: 'en' },
        elements: [{ id: 'prod', kind: 'product', refs: [] }],
        scenes: [{ id: 'scene', shots: [{ id: 'demo', dur_s: seconds, camera: policy.template[0][0],
          action: goal, refs: ['prod'], takes: [], capture: { recipeKey: key, reasons },
          pick: { provider: Object.keys(policy.dialects)[0], source: policy.shot_sources[0],
            capability: 'video.shot', model: null, est_usd: 0 } }] }],
      });
      assert(board.ok);
      const [shot] = shots(board.value);
      async function take(label: string, loginAt = -1, missing = false) {
        const runId = `shoot-${ctx.seed}-${label}`;
        let index = 0;
        let observations = 0;
        const result = await shootRecipe(missing ? { ...shot, capture: { reasons } } : shot, store, {
          allowedApps: [app],
          async observe() {
            observations++;
            const login = index === loginAt;
            const pixels = new Uint8Array(4 * 4).fill(12);
            pixels.fill(231, 0, index === 0 ? 8 : 4);
            return { login, view: { app, title: titles[index], elements: index < steps.length
              ? [{ ...steps[index].target, box: { x: 2, y: 0, w: 2, h: 1 } }] : [] },
              frame: { app, pixels, width: 4, height: 1, regions: [
                { kind: 'vault', rect: [0, 0, 1, 1] },
                { kind: 'field', name: index === 0 ? 'Recovery code' : 'Note', rect: [1, 0, 2, 1] },
              ] } };
          },
          async perform(line, signal) {
            assert(!signal.aborted && line.startsWith('click '));
            index++;
            return 'done';
          },
        }, root, runId);
        assert.equal(result.modelCalls, 0);
        if (missing) {
          assert.equal(result.status, 'needs-recipe');
          assert.equal(observations, 0);
          return [];
        }
        assert.equal(result.status, loginAt < 0 ? 'done' : 'login');
        assert.equal(index, loginAt < 0 ? 2 : loginAt);
        assert.equal(observations, index + 1);
        if (loginAt < 0) assert(store.reactions().some(r => r.runId === runId && r.modelCalls === 0 && r.path === 'recipe'));
        const dir = join(root, runId);
        const timeline = JSON.parse(readFileSync(join(dir, 'timeline.json'), 'utf8'));
        assert.equal(timeline.runId, runId);
        assert.equal(timeline.complete, loginAt < 0);
        const track = readFileSync(join(dir, timeline.subtitles), 'utf8');
        assert(track.startsWith('WEBVTT'));
        assert.equal(track.match(/ --> /g)?.length, index);
        const rows = createScreenLedger({ dir }).rows();
        const proposals = rows.filter(row => row.kind === 'mask-proposal');
        assert.equal(proposals.length, 1);
        assert.equal(proposals[0].runId, runId);
        assert.deepEqual(proposals[0].rect, [1, 0, 2, 1]);
        assert.equal(proposals[0].sourceSeq, timeline.steps[0].sourceSeq);
        for (const folder of ['frames', 'thumbs']) {
          const files = readdirSync(join(dir, folder));
          assert.equal(files.length, index * 2);
          for (const file of files) assert(!readFileSync(join(dir, folder, file)).includes(231));
        }
        const recorded: MotionStep[] = timeline.steps;
        assert.equal(recorded.length, index);
        for (const [i, step] of recorded.entries()) {
          assert(track.includes('\n' + reasons[i] + '\n'));
          assert.equal(step.start_ms, seconds * 1000 * i / 2);
          assert.equal(step.end_ms, seconds * 1000 * (i + 1) / 2);
          const pixels = readFileSync(join(dir, step.frame));
          assert.equal(pixels[0], 0);
          assert.equal(pixels[4], i ? 12 : 0);
          assert.equal(pixels[8], 12);
        }
        ctx.recorder.event('motion.shoot', { runId, proposals, recorded });
        return recorded;
      }
      const first = await take('first');
      assert.deepEqual(await take('again'), first);
      await take('login', 1);
      await take('missing', -1, true);
      assert.equal(store.reactions().filter(r => r.path === 'recipe' && r.modelCalls === 0 && r.outcome === 'done').length, 2);
      return { ok: true };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
