import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runGraph } from '../../../graph-runner/runner.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-49704',
  title: 'Receipt requires the expected members and valid evidence',
  async run(ctx) {
    const ids = ['a', 'b', 'c', 'd', 'e'];
    const parts = ids.map(part => ({ part, units: [part], outcome: 'done', files: [`${part}.txt`], base: null, evidence: [`member/${part}/receipt.json`] }));
    const failures: string[] = [];
    for (const mode of ['missing', 'number', 'object', 'complete', 'legacy'] as const) {
      const root = join(ctx.universeRoot, 'corefix-49704', mode);
      const ledger = join(root, 'receipt.jsonl');
      const inputParts = mode === 'missing' ? parts.slice(0, 4) : parts.map((p, i) => i === 4 && (mode === 'number' || mode === 'object') ? { ...p, evidence: mode === 'number' ? 42 : { link: 'invalid' } } : p);
      const pass = mode === 'complete' || mode === 'legacy';
      try {
        const result = await runGraph(resolve(import.meta.dir, '../../../../graphs/work/aggregate-receipt.yaml'), {
          quiet: true, input: { ask: 'Union goal 1', context: { cell: 'M5-RECEIPT-ONE-AGGREGATE', parts: inputParts, units: mode === 'missing' ? ids.slice(0, 4) : ids, ...(mode === 'legacy' ? {} : { expected_members: ids }), receipt_ledger: ledger } }, deps: { root },
        });
        const rows = existsSync(ledger) ? readFileSync(ledger, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line)) : [];
        const expected = pass ? ['aggregate', 'receipt', 'done'] : ['aggregate', 'needs-human'];
        const links = rows[0]?.details?.aggregate?.members;
        const good = JSON.stringify(result.path) === JSON.stringify(expected) && (pass
          ? rows.length === 1 && rows[0].status === 'PASS' && JSON.stringify(links) === JSON.stringify(parts.map(({part, evidence}) => ({part, evidence}))) && JSON.stringify(result.unitCalls?.map(c => [c.unit, c.exit])) === JSON.stringify([['aggregate', 'done']])
          : !existsSync(ledger));
        if (!good) failures.push(`${mode}: expected path ${JSON.stringify(expected)} and ${pass ? 'one PASS with five links' : 'no PASS'}, observed path ${JSON.stringify(result.path)} and ${rows.length} rows`);
        const aggregateNode = result.nodes.find(node => node.nodeId === result.path[0]);
        const output = typeof aggregateNode?.output === 'string' ? JSON.parse(aggregateNode.output) : null;
        if (mode === 'missing') {
          const check = output?.result?.checks?.find((c: { check: string }) => c.check === 'expected-members');
          if (JSON.stringify(check?.parts) !== JSON.stringify(['e'])) failures.push(`missing-name: expected missing member ["e"], observed ${JSON.stringify(check?.parts ?? null)}`);
        }
        if (mode === 'number' || mode === 'object') {
          const check = output?.result?.checks?.find((c: { check: string }) => c.check === 'members-linked');
          if (check?.ok !== false || JSON.stringify(check?.parts) !== JSON.stringify(['e'])) failures.push(`${mode}-check: expected members-linked failure for ["e"], observed ${JSON.stringify(check ?? null)}`);
        }
      } catch (e) {
        failures.push(`${mode}: expected graph result and ${pass ? 'one PASS' : 'needs-human without PASS'}, observed exception ${String(e)}`);
      }
    }
    return failures.length ? { ok: false, diff: failures.join('\u2028') } : { ok: true };
  },
}];
