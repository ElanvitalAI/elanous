// Partial evidence: rehearsal safeguards and the same-run card-to-video trace.
// This scene does not assert that a Figma frame exists.
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { Database } from 'bun:sqlite';
import { simWorldScenarios as chain } from './coevo-demo-chain.js';
import { simWorldScenarios as rehearsal } from './coevo-demo-azure-3x.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COEVO-GROWTH-PATH-FIGMA',
  title: 'Co-evolution rehearsal safeguards and run trace',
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
      return { ok: true };
    } catch (error) {
      return simWorldFailure(String(error), 'Co-evolution rehearsal evidence failed');
    }
  },
}];
