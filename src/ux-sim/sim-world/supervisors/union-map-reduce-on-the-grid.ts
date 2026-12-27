// Partial evidence: a missing map shard must be named, not silently omitted.
import { compileUnionMap, reduceUnionMap } from '../../../kit/union-spec/map-reduce.js';
import { parseUnionSpec } from '../../../kit/union-spec/schema.js';
import { carryOnce, type CarryBook, type CarryPorts } from '../../../kit/grid/carry.js';
import { estateOf } from '../../../kit/grid/next-captain.js';
import { join } from 'node:path';
import { envelopeId, readReceipt } from '../../../kit/grid/envelope.js';
import { plainWork } from '../fleet/grid-work-envelope.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'UNION-MAP-REDUCE-ON-THE-GRID',
  title: 'Missing shard results are reported by the Union reducer',
  async run(ctx) {
    const spec = parseUnionSpec(JSON.stringify({ apiVersion: 'elanous/v1', kind: 'Union', metadata: { name: 'proof' }, spec: {
      goal: 'Collect results', bodies: { maker: { needs: { verbs: ['make'] } } },
      topology: { pattern: 'map-reduce', map: { body: 'maker', over: { items: ['a', 'b'] }, shardSize: 1 }, reduce: { strategy: 'concat' } },
    } }));
    if (Array.isArray(spec)) return simWorldFailure('Invalid fixture', JSON.stringify(spec));
    const result = reduceUnionMap(compileUnionMap(spec), [{ shard: 'proof:s1', ok: true, output: 'first', ranOn: 'synthetic', attempts: 1 }]);
    ctx.recorder.event('partial-union-reduction', { ...result });
    if (result.outcome !== 'needs-human' || JSON.stringify(result.failed) !== '["proof:s2"]')
      return simWorldFailure('Missing shard must be named', JSON.stringify(result));
    const data = plainWork({ gives: 'data', write: [], done: [{ id: 'D1', text: 'A complete result' }] });
    const receipt = readReceipt(data, `GRID_RECEIPT ${envelopeId(data)}\nD1 proven ready\nanswer ${'x'.repeat(2001)}\nGRID_END`);
    if (receipt.complete || receipt.answer !== undefined)
      return simWorldFailure('Oversized data must not become a truncated success', JSON.stringify(receipt));
    // HQ must retain complete shard rows before it hands a lost captain's estate on.
    const book: CarryBook = { batch: 'b', captain: 'c', at: 'captain', dir: 'chunk', until: 1000, want: 0,
      chunk: { batch: 'b', captain: 'c', base: 'a'.repeat(40), places: 1, tries: 1, envelopes: [] }, seats: [], running: {}, done: [] };
    let lines = ['{"envelope":"first","settled":"answered","words":"alpha"}', 'broken', '{"envelope":"second","settled":"answered","words":"beta"}'];
    const ports = { root: join(ctx.universeRoot, 'carry'), now: () => 1,
      look: (_h: string, _d: string, n: number) => ({ out: [], keep: [], without: [], ended: false, quiet: 0, rows: lines.slice(n) }),
      put: () => true, working: () => {}, save: () => {} } as unknown as CarryPorts;
    let refused = false;
    try { await carryOnce(book, ports); } catch { refused = true; }
    if (!refused || book.rowsRead !== 1 || estateOf(book).rows.length !== 1)
      return simWorldFailure('Broken receipt must not be skipped', JSON.stringify({ refused, rows: book.rows, read: book.rowsRead }));
    lines[1] = '{"envelope":"middle","settled":"lost"}';
    await carryOnce(book, ports);
    await carryOnce(book, ports);
    const rows = estateOf(book).rows as { envelope: string; words?: string }[];
    ctx.recorder.event('captain-handover-rows', { rows });
    if (JSON.stringify(rows.map(r => [r.envelope, r.words ?? null])) !== '[["first","alpha"],["middle",null],["second","beta"]]')
      return simWorldFailure('Captain handover lost or duplicated a receipt', JSON.stringify(rows));
    return { ok: true };
  },
}];
