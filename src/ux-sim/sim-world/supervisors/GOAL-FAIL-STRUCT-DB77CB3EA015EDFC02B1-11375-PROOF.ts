// The original failure's Bun assertion must survive later output in the measured open row.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openRows } from '../../../worker/open-rows.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FAIL-STRUCT-DB77CB3EA015EDFC02B1-11375-PROOF',
  title: 'A synthetic Bun failure is measured with its diagnostic intact',
  async run(ctx) {
    {
    const checkout = join(ctx.universeRoot, 'failure-proof');
    mkdirSync(join(checkout, 'src/a'), { recursive: true });
    writeFileSync(join(checkout, 'src/a/failure.test.ts'), '');
    const goal = '## CONTRACT\n```yaml\n' + JSON.stringify({
      contract: 'goal-contract@1', core: [{ id: 'C1', claim: 'failure is actionable', security4: 'none',
        proof: { kind: 'synthetic', ref: 'bun test src/a/failure.test.ts', status: 'new' } }], edges: [],
    }) + '\n```';
    const output = ['error: expect(received).toBe(expected)', 'Expected: 42', 'Received: 17',
      '(fail) F9 export preflight', ...Array(12).fill('later output'), '40 pass', '1 fail', '198 expect() calls', 'Ran 41 tests', 'done'].join('\n');
    let calls = 0;
    const rows = await openRows({ goal, checkout, reply: '', signal: new AbortController().signal,
      run: async (_cwd, argv) => { calls++; ctx.recorder.event('synthetic-bun-entry', { argv }); return { code: 1, out: output }; } });
    const row = rows.find(r => r.id === 'C1');
    const checks = {
      oneInvocation: calls === 1,
      oneRow: rows.length === 1,
      measuredFailure: row?.unmeasured !== true && row?.reason.startsWith('red bun test src/a/failure.test.ts:') === true,
      test: row?.reason.includes('(fail) F9 export preflight') === true,
      assertion: row?.reason.includes('error: expect(received).toBe(expected)') === true,
      expected: row?.reason.includes('Expected: 42') === true,
      received: row?.reason.includes('Received: 17') === true,
      tally: row?.reason.includes('1 fail') === true,
    };
    ctx.recorder.event('measured-failure', { checks, row });
    if (!Object.values(checks).every(Boolean)) return simWorldFailure('synthetic failure was not measured with its diagnostic', JSON.stringify({ checks, row }));
    }
    {
    const root = ctx.universeRoot;
    mkdirSync(join(root, 'scripts/release-loop'), { recursive: true });
    writeFileSync(join(root, 'scripts/release-loop/preflight.test.ts'), '');
    const goal = '## CONTRACT\n```yaml\n' + JSON.stringify({ contract: 'goal-contract@1', core: [{ id: 'C1', claim: 'failed preflight is actionable', security4: 'none', proof: { kind: 'synthetic', ref: 'bun test scripts/release-loop/preflight.test.ts', status: 'new' } }], edges: [] }) + '\n```';
    const output = ['error: expect(received).toBe(expected)', 'Expected: "one main head"', 'Received: "two main heads"', '(fail) F9 export preflight records one main head, separates code literals, and names the cut-minus-60 manual check time', ...Array(12).fill('later output'), '40 pass', '1 fail', '198 expect() calls', 'Ran 41 tests', 'done'].join('\n');
    const calls: string[] = [];
    const rows = await openRows({ goal, checkout: root, reply: '', signal: new AbortController().signal, run: async (_cwd, argv) => { calls.push(argv.join(' ')); return { code: 1, out: output }; } });
    const row = rows.find(r => r.id === 'C1');
    const checks = {
      command: calls.includes('bun test scripts/release-loop/preflight.test.ts'),
      red: !!row && !row.unmeasured && row.reason.startsWith('red bun test scripts/release-loop/preflight.test.ts:'),
      name: !!row?.reason.includes('F9 export preflight records one main head, separates code literals, and names the cut-minus-60 manual check time'),
      assertion: !!row?.reason.includes('error: expect(received).toBe(expected)'),
      expected: !!row?.reason.includes('Expected: "one main head"'),
      received: !!row?.reason.includes('Received: "two main heads"'),
      tally: !!row?.reason.includes('1 fail'),
    };
    ctx.recorder.event('bun-failure-diagnostic', { checks, reason: row?.reason });
    return Object.values(checks).every(Boolean) ? { ok: true } : { ok: false, reason: 'Bun failure diagnostic lost', diff: JSON.stringify({ checks, reason: row?.reason }) };
    }
  },
}];
