// Co-evolution rehearsal safeguards, same-run card-to-video trace, Figma growth-path frame, and destructive-screen OK guard.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Database } from 'bun:sqlite';
import { createRecipeStore, runWithRecipe, type RecipeDriver } from '../../../graph-runner/capability-providers/computer-use-recipe.js';
import type { CoevoRehearsalSummary } from '../../../rtcu/coevo-demo-rehearsal.js';
import { simWorldScenarios as chain } from './coevo-demo-chain.js';
import { simWorldScenarios as rehearsal } from './coevo-demo-azure-3x.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

function readSummaries(dir: string): { seriesDir: string; summary: CoevoRehearsalSummary }[] {
  return readdirSync(dir, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && existsSync(join(dir, entry.name, 'summary.json')))
    .map(entry => {
      const seriesDir = join(dir, entry.name);
      return { seriesDir, summary: JSON.parse(readFileSync(join(seriesDir, 'summary.json'), 'utf8')) as CoevoRehearsalSummary };
    });
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COEVO-GROWTH-PATH-FIGMA',
  title: 'Co-evolution rehearsal safeguards, run trace, Figma growth-path frame, and destructive-screen OK guard',
  async run(ctx) {
    try {
      const chainRoot = join(ctx.universeRoot, 'chain');
      const rehearsalRoot = join(ctx.universeRoot, 'rehearsal');
      mkdirSync(chainRoot, { recursive: true });
      mkdirSync(rehearsalRoot, { recursive: true });
      const result = await chain[0]!.run({ ...ctx, universeRoot: chainRoot });
      assert.equal(result.ok, true, 'card to video chain failed');
      const db = new Database(join(chainRoot, 'recipe-ledger.sqlite'), { readonly: true });
      try {
        const rows = db.query<{ kind: string; run_id: string }, []>(
          'SELECT kind, run_id FROM recipe_ledger ORDER BY rowid').all();
        assert.deepEqual(rows.map(row => row.kind), ['card', 'recipe', 'weave', 'video', 'edge-repair', 'motion-mask', 'layer-badge']);
        assert.deepEqual([...new Set(rows.map(row => row.run_id))], [`demo-${ctx.engine}-${ctx.seed}`]);
      } finally { db.close(); }
      const safety = await rehearsal[0]!.run({ ...ctx, universeRoot: rehearsalRoot });
      assert.equal(safety.ok, true, 'rehearsal fallback or safety gate failed');

      // C1: verify the actual Figma growth-path frame (1 frame, central hand, 6 surrounding nodes, 6 bidirectional arrows).
      const passRows = readSummaries(join(rehearsalRoot, 'pass'));
      assert.equal(passRows.length, 1, 'expected one passing rehearsal summary');
      const { seriesDir, summary } = passRows[0]!;
      const frame = summary.figmaFrame;
      assert.ok(frame, 'passing rehearsal must produce a Figma frame');
      assert.equal(frame.frameCount, 1, 'expected exactly 1 Figma frame');
      assert.equal(frame.center.id, 'hand');
      assert.equal(frame.center.role, 'central-hand');
      assert.equal(frame.surrounding.length, 6, 'expected 6 surrounding nodes');
      const surroundingIds = frame.surrounding.map(node => node.id);
      assert.equal(new Set(surroundingIds).size, 6, 'surrounding node ids must be unique');
      assert.ok(frame.surrounding.every(node => node.role === 'surrounding'));
      assert.equal(frame.arrows.length, 6, 'expected 6 bidirectional arrows');
      assert.ok(frame.arrows.every(arrow =>
        arrow.direction === 'bidirectional' && arrow.from === 'hand' && surroundingIds.includes(arrow.to)));
      assert.deepEqual(frame.runIds, summary.attempts.map(attempt => attempt.runId));
      const savedFrame = JSON.parse(readFileSync(join(seriesDir, 'figma-frame.json'), 'utf8'));
      assert.deepEqual(savedFrame, frame);

      // RED and remote-invalid rehearsals must not emit a Figma frame.
      const redRows = readSummaries(join(rehearsalRoot, 'red'));
      const remoteRows = readSummaries(join(rehearsalRoot, 'remote'));
      assert.equal(redRows[0]?.summary.figmaFrame, null, 'RED rehearsal must not emit a Figma frame');
      assert.equal(remoteRows[0]?.summary.figmaFrame, null, 'remote-invalid rehearsal must not emit a Figma frame');

      // Destructive-screen bare OK click without confirmation must return needs-human and perform 0 clicks.
      const destructiveStore = createRecipeStore(join(ctx.universeRoot, 'destructive-recipes'), `dest-${ctx.seed}-${'k'.repeat(28)}`);
      let performed = 0;
      const destructiveDriver: RecipeDriver = {
        mode: 'dry-run',
        async observe() {
          return {
            app: 'Files',
            title: 'Confirm Delete',
            elements: [
              { layer: 'ax', role: 'button', name: 'OK', box: { x: 10, y: 10, w: 20, h: 20 } },
              { layer: 'ax', role: 'AXStaticText', name: 'Delete 3 files permanently?', box: { x: 10, y: 40, w: 120, h: 20 } },
            ],
          };
        },
        async perform() { performed++; },
      };
      const destructive = await runWithRecipe({ goal: 'Confirm deletion', target_app: 'Files' }, {
        store: destructiveStore,
        driver: destructiveDriver,
        scenario: `destructive-${ctx.seed}`,
        now: Date.now,
        planner: async () => ({ ok: true, lines: ['click 20 20'] }),
      });
      assert.equal(destructive.outcome, 'needs-human', 'destructive-screen OK without confirmation must return needs-human');
      assert.equal(performed, 0, 'destructive-screen OK without confirmation must not perform any click');

      return { ok: true };
    } catch (error) {
      return simWorldFailure(String(error), 'Co-evolution rehearsal evidence failed');
    }
  },
}];
