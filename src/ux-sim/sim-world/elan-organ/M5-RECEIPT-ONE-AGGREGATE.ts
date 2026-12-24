import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { runGraph } from '../../../graph-runner/runner.js';
import type { OrganPart } from '../../../kit/elan-organ/aggregate.js';
import { simWorldScenarios as fanout } from './m5-captain-fanout.js';
import { repeatedUnionFailure } from '../worker/elan-core.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'M5-RECEIPT-ONE-AGGREGATE',
  title: 'One aggregate receipt and five member links, with recovery and a recalled lesson',
  async run(ctx) {
    const fixture = parse(readFileSync(join(import.meta.dir, '../../worlds/packs/elan-organ/M5-RECEIPT-ONE-AGGREGATE.yaml'), 'utf8')).fixtures;
    assert.equal(fixture.shadow, false);
    const units = ['a', 'b', 'c', 'd', 'e'];
    assert.equal(fixture.members, units.length);
    assert.equal(fixture.hosts, 2);
    const parts: OrganPart[] = units.map(part => ({ part, units: [part], outcome: 'done', files: [`${part}.txt`], base: null, evidence: [`member/${part}/receipt.json`] }));
    const graph = resolve(import.meta.dir, '../../../../graphs/work/aggregate-receipt.yaml');
    const recovery = await fanout[0]!.run(ctx);
    if (!recovery.ok) return recovery;
    for (const mode of ['complete', 'failed', 'missing', 'unlinked', 'duplicate'] as const) {
      const root = join(ctx.universeRoot, 'receipt', mode);
      const ledger = join(root, 'receipt.jsonl');
      const incoming = mode === 'missing' ? parts.slice(0, 4) : parts.map((part, i) => i !== 4 ? part : {
        ...part,
        ...(mode === 'failed' ? { outcome: 'failed' as const } : {}),
        ...(mode === 'unlinked' ? { evidence: [] } : {}),
        ...(mode === 'duplicate' ? { part: 'a' } : {}),
      });
      const result = await runGraph(graph, { quiet: true, input: { ask: fixture.goal, context: { cell: fixture.cell, parts: incoming, units, receipt_ledger: ledger } }, deps: { root } });
      if (mode !== 'complete') {
        assert.deepEqual(result.path, ['aggregate', 'needs-human']);
        assert.equal(existsSync(ledger), false);
        continue;
      }
      assert.deepEqual(result.path, ['aggregate', 'receipt', 'done']);
      const rows = readFileSync(ledger, 'utf8').trim().split('\n').map(line => JSON.parse(line));
      assert.equal(rows.length, fixture.receipts);
      // C1: exactly one passing receipt and five individually linked members.
      assert.equal(rows.length, 1);
      assert.equal(rows[0].details.aggregate.members.length, 5);
      assert.deepEqual(rows[0].details.aggregate.members.map((m: { part: string; evidence: string[] }) => [m.part, m.evidence]),
        units.map(part => [part, [`member/${part}/receipt.json`]]), 'C1: five member links');
      assert.equal(rows[0].status, 'PASS');
      // U1: the single union goal has five members on the two-host fixture.
      assert.equal(fixture.goal, 'Union goal 1');
      assert.equal(fixture.members, 5);
      assert.equal(fixture.hosts, 2);
      assert.deepEqual(rows[0].details.aggregate.members.map((m: { part: string; evidence: string[] }) => [m.part, m.evidence]),
        units.map(part => [part, [`member/${part}/receipt.json`]]), 'U1: five member links');
      assert.equal(rows[0].details.cell, fixture.cell);
      assert.deepEqual(rows[0].details.aggregate.members.map((m: { part: string; evidence: string[] }) => [m.part, m.evidence]), units.map(part => [part, [`member/${part}/receipt.json`]]));
      assert.deepEqual(result.unitCalls?.map(c => [c.unit, c.exit]), [['aggregate', 'done']]);
    }
    const world = parse(readFileSync(join(import.meta.dir, 'union-scale-out.facts.yaml'), 'utf8'));
    // The shared rig runs two failing sibling bodies in one persistent store, then
    // starts the same Elan again and checks its product-recalled lesson and dispatch.
    return repeatedUnionFailure(ctx, { ...world.capacity, hostname: world.hosts[0] });
  },
}];
