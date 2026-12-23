import assert from 'node:assert/strict';
import { Database } from 'bun:sqlite';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createRecipeStore, runWithRecipe, type RecipeDriver } from '../../../graph-runner/capability-providers/computer-use-recipe.js';
import { readPlay } from '../../../graph-v2/play/play.js';
import { parseScreenRecordings, recordedBrainHost } from '../../../graph-v2/play/screen-recording.js';
import { replayOutputCard, runOutputFirstCard } from '../../../rtcu/output-first-card.js';
import { RECIPE_REPAIRS_FILE } from '../../../rtcu/recipe-weave.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'COREFIX-49345-3';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'Failure after temperRecipe leaves no orphan Play or JSONL repair rows',
  async run(ctx) {
    try {
      const root = ctx.universeRoot;
      const run = `corefix-3-${ctx.engine}-${ctx.seed}`;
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

      // Fault 1: blocked foreground/login window in motionFrame must not leave Play or repair rows.
      const blockedFrame = {
        app, width: 1, height: 1, pixels: new Uint8Array(4),
        regions: [{ kind: 'window', name: 'Login', app: 'OtherApp', rect: [0, 0, 1, 1] }],
      } as const;
      await assert.rejects(replayOutputCard(root, card, {
        storeDir, store, driver, recording, seed: ctx.seed, motionFrame: blockedFrame,
      }), /Remove the blocked app/);
      assert.equal(readPlay(root, `${run}-play`), undefined, 'Play must not remain after blocked capture');
      assert.equal(existsSync(join(storeDir, RECIPE_REPAIRS_FILE)), false, 'Repairs JSONL must not remain after blocked capture');

      // Fault 2: SQLite transaction failure after temperRecipe must roll back Play and repair rows.
      const db = new Database(join(root, 'recipe-ledger.sqlite'));
      try {
        db.run(`CREATE TABLE IF NOT EXISTS recipe_ledger (
          graph TEXT, run_id TEXT, node TEXT, kind TEXT, detail TEXT, payload TEXT NOT NULL,
          PRIMARY KEY (graph, run_id, node, kind, detail))`);
        db.run(`CREATE TRIGGER fail_replay_insert BEFORE INSERT ON recipe_ledger
          WHEN NEW.detail = 'replay'
          BEGIN SELECT RAISE(ABORT, 'injected ledger failure'); END`);
      } finally { db.close(); }

      title = 'Settings';
      await assert.rejects(replayOutputCard(root, card, {
        storeDir, store, driver, recording, seed: ctx.seed,
        motionFrame: { app, width: 1, height: 1, pixels: new Uint8Array(4), regions: [] },
      }), /injected ledger failure/);
      assert.equal(readPlay(root, `${run}-play`), undefined, 'Play must be rolled back on SQLite failure');
      assert.equal(existsSync(join(storeDir, RECIPE_REPAIRS_FILE)), false, 'Repairs JSONL must be rolled back on SQLite failure');

      const checkDb = new Database(join(root, 'recipe-ledger.sqlite'), { readonly: true });
      try {
        const count = checkDb.query<{ n: number }, [string]>('SELECT COUNT(*) AS n FROM recipe_ledger WHERE run_id=?').get(run)!.n;
        assert.equal(count, 0);
      } finally { checkDb.close(); }

      ctx.recorder.event('corefix.3.atomic.rollback', { runId: run });
      return { ok: true };
    } catch (error) {
      return simWorldFailure(error instanceof Error ? error.message : String(error), 'Partial publish remained after failure');
    }
  },
}];
