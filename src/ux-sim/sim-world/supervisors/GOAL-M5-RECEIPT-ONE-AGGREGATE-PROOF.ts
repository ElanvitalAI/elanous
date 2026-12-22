import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runGraph } from '../../../graph-runner/runner.js';
import type { OrganPart } from '../../../kit/elan-organ/aggregate.js';
import type { SimWorldScenario } from '../types.js';

// Synthetic member events enter the production graph. No process lifecycle changes:
// setsid, double-fork, sync-busy, reaper, Windows and inherited-fd are not applicable.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-M5-RECEIPT-ONE-AGGREGATE-PROOF',
  title: 'Five member evidence links survive aggregate@1 in one receipt',
  async run(ctx) {
    const units = ['a', 'b', 'c', 'd', 'e'];
    const parts: OrganPart[] = units.map(part => ({ part, units: [part], outcome: 'done',
      files: [`${part}.txt`], base: null, evidence: [`member/${part}/receipt.json`] }));
    const graph = resolve(import.meta.dir, '../../../../graphs/work/aggregate-receipt.yaml');
    for (const mode of ['complete', 'failed', 'missing', 'unlinked', 'duplicate'] as const) {
      const root = join(ctx.universeRoot, mode);
      const ledger = join(root, 'receipt.jsonl');
      const incoming = mode === 'missing' ? parts.slice(0, 4) : parts.map((part, i) => i !== 4 ? part : {
        ...part, ...(mode === 'failed' ? { outcome: 'failed' } : {}),
        ...(mode === 'unlinked' ? { evidence: [] } : {}),
        ...(mode === 'duplicate' ? { part: 'a' } : {}),
      });
      const state = await runGraph(graph, { quiet: true,
        input: { ask: 'Collect member outputs', context: { cell: 'M5-RECEIPT-ONE-AGGREGATE',
          parts: incoming, units, receipt_ledger: ledger } },
        deps: { root },
      });
      if (mode !== 'complete') {
        assert.deepEqual(state.path, ['aggregate', 'needs-human']);
        assert.equal(existsSync(ledger), false);
      } else {
        assert.deepEqual(state.path, ['aggregate', 'receipt', 'done']);
        const rows = readFileSync(ledger, 'utf8').trim().split('\n').map(line => JSON.parse(line));
        assert.equal(rows.length, 1);
        assert.equal(rows[0].status, 'PASS');
        assert.equal(rows[0].details.cell, 'M5-RECEIPT-ONE-AGGREGATE');
        assert.deepEqual(rows[0].details.aggregate.members, [
          { part: 'a', evidence: ['member/a/receipt.json'] },
          { part: 'b', evidence: ['member/b/receipt.json'] },
          { part: 'c', evidence: ['member/c/receipt.json'] },
          { part: 'd', evidence: ['member/d/receipt.json'] },
          { part: 'e', evidence: ['member/e/receipt.json'] },
        ]);
        assert.deepEqual(state.unitCalls?.map(c => [c.unit, c.exit]), [['aggregate', 'done']]);
      }
      ctx.recorder.event('aggregate.receipt', { mode, path: state.path });
    }
    return { ok: true };
  },
}];
