import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createScreenLedger } from '../../../../apps/desktop/src/computer-use-ledger.js';
import { createRecipeStore, recipeId, recipeKey } from '../../../graph-runner/capability-providers/computer-use-recipe.js';
import { parseShotlist, policy, shots } from '../../../kit/atelier-storyboard/shotlist.js';
import { shootRecipe } from '../../../rtcu/recipe-shoot.js';
import type { MotionStep } from '../../../video-pipeline/onboarding-recording.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-COEVO-MOTION-RECIPE-SHOOT-NEXT-PROOF',
  title: 'Two reshoots keep masked frame hashes identical without planning',
  async run(ctx) {
    const root = mkdtempSync(join(process.env.TMPDIR || tmpdir(), 'reshoot-'));
    try {
      const app = 'Sim motion editor';
      const goal = 'Preview the scene';
      const titles = ['Library', 'Scene', 'Preview'];
      const reasons = ['Open the scene', 'Preview the result'];
      const key = recipeKey(goal, app);
      const steps = ['Open', 'Preview'].map((name, i) => ({
        verb: 'click' as const, target: { layer: 'ax' as const, role: 'button', name }, expect: { title: titles[i] },
      }));
      const recipe = { key, goal, target_app: app, steps, revision: 1, done: { title: titles[2] } };
      const store = createRecipeStore(join(root, 'recipes'), `sim-signing-key-${ctx.seed}`);
      assert(store.save({ ...recipe, id: recipeId(recipe) }));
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
      async function take(label: string, privatePixel: number, visiblePixel: number, mismatch = false) {
        let index = 0;
        const result = await shootRecipe(shot, store, {
          allowedApps: [app],
          async observe() {
            // The two takes have different secret bytes but the same visible RGBA region.
            const pixels = new Uint8Array(16).fill(visiblePixel + index);
            pixels.fill(privatePixel, 0, 8);
            return { login: false, view: { app, title: mismatch ? 'Changed screen' : titles[index],
              elements: index < steps.length ? [{ ...steps[index].target, box: { x: 2, y: 0, w: 2, h: 1 } }] : [] },
              frame: { app, pixels, width: 4, height: 1, regions: [
                { kind: 'vault', rect: [0, 0, 1, 1] },
                { kind: 'field', name: 'Recovery code', rect: [1, 0, 2, 1] },
              ] } };
          },
          async perform(line, signal) {
            assert(!signal.aborted && line.startsWith('click '));
            index++;
            return 'done';
          },
        }, root, label);
        assert.equal(result.status, mismatch ? 'failed' : 'done');
        assert.equal(result.modelCalls, 0);
        assert.equal(index, mismatch ? 0 : steps.length);
        const dir = join(root, label);
        const timeline = JSON.parse(readFileSync(join(dir, 'timeline.json'), 'utf8'));
        assert.equal(timeline.complete, !mismatch);
        const recorded: MotionStep[] = timeline.steps;
        assert.equal(recorded.length, index);
        for (const [i, step] of recorded.entries()) {
          const expected = Buffer.alloc(16, visiblePixel + i);
          expected.fill(0, 0, 8);
          const bytes = readFileSync(join(dir, step.frame));
          assert.deepEqual(bytes, expected);
          assert.equal(step.frameSha256, createHash('sha256').update(expected).digest('hex'));
          assert.equal(step.start_ms, Math.round(i * seconds * 1000 / steps.length));
          assert.equal(step.end_ms, Math.round((i + 1) * seconds * 1000 / steps.length));
          assert.equal(step.width, 4);
          assert.equal(step.height, 1);
        }
        ctx.recorder.event('motion.reshoot', { runId: label, modelCalls: result.modelCalls, recorded });
        return { recorded, subtitles: readFileSync(join(dir, 'reasons.vtt'), 'utf8'),
          rawHashes: createScreenLedger({ dir }).rows().filter(r => r.kind === 'action').map(r => r.frameSha256) };
      }
      const first = await take('first', 231, 12);
      const again = await take('again', 179, 12);
      assert.deepEqual(again.recorded, first.recorded);
      assert.equal(again.subtitles, first.subtitles);
      assert.notDeepEqual(again.rawHashes, first.rawHashes);
      const changed = await take('visible-change', 179, 13);
      assert.notDeepEqual(changed.recorded.map(s => s.frameSha256), first.recorded.map(s => s.frameSha256));
      await take('mismatch', 179, 12, true);
      const reactions = store.reactions();
      assert.equal(reactions.length, 4);
      assert(reactions.every(r => r.path === 'recipe' && r.modelCalls === 0));
      // No processes are spawned: setsid/double-fork/sync-busy/reaper/windows/inherited-fd are n/a.
      return { ok: true };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
