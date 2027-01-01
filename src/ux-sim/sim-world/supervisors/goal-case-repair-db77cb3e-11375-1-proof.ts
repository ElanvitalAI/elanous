// A synthetic Bun proof must leave the assertion visible when the tally comes later.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openRows } from '../../../worker/open-rows.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CASE-REPAIR-DB77CB3E-11375-1-PROOF',
  title: 'Bun failure keeps its assertion',
  async run(ctx) {
    const root = ctx.universeRoot;
    mkdirSync(join(root, 'src/a'), { recursive: true });
    writeFileSync(join(root, 'src/a/proof.test.ts'), '');
    const goal = '## CONTRACT\n```yaml\n' + JSON.stringify({ contract: 'goal-contract@1', core: [{ id: 'C1', claim: 'failure is actionable', security4: 'none', proof: { kind: 'synthetic', ref: 'bun test src/a/proof.test.ts', status: 'new' } }], edges: [] }) + '\n```';
    const output = ['error: expect(received).toBe(expected)', 'Expected: 42', 'Received: 17', '(fail) F9 export preflight', ...Array(12).fill('later output'), '40 pass', '1 fail', '198 expect() calls', 'Ran 41 tests', 'done'].join('\n');
    const rows = await openRows({ goal, checkout: root, reply: '', signal: new AbortController().signal, run: async () => ({ code: 1, out: output }) });
    const row = rows.find(r => r.id === 'C1');
    const checks = { red: !!row && !row.unmeasured && row.reason.startsWith('red bun test src/a/proof.test.ts:'), test: !!row?.reason.includes('F9 export preflight'), assertion: !!row?.reason.includes('error: expect(received).toBe(expected)'), expected: !!row?.reason.includes('Expected: 42'), tally: !!row?.reason.includes('1 fail') };
    ctx.recorder.event('bun-diagnostic', { checks, reason: row?.reason });
    return Object.values(checks).every(Boolean) ? { ok: true } : { ok: false, reason: 'Bun failure diagnostic lost', diff: JSON.stringify({ checks, reason: row?.reason }) };
  },
}];
