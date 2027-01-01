import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openRows } from '../../../worker/open-rows.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-3F4CD76A1934B4F8FF67-25011-PROOF',
  title: 'Mixed skipped tests remain unmeasured',
  async run(ctx) {
    const root = ctx.universeRoot;
    mkdirSync(join(root, 'src/example'), { recursive: true });
    writeFileSync(join(root, 'src/example/sandbox.test.ts'), `import { test, expect } from 'bun:test';\ntest('portable', () => expect(true).toBe(true));\ntest.skip('requires macOS sandbox', () => {});\n`);
    const goal = 'The worker runs this test on main before you start: src/example/sandbox.test.ts · CASE-REPAIR-EXAMPLE-1';
    const rows = await openRows({ goal, checkout: root, reply: '', signal: new AbortController().signal });
    ctx.recorder.event('named-test', { rows });
    if (rows.length !== 1 || rows[0]?.id !== 'TEST' || rows[0]?.unmeasured !== true || !rows[0]?.reason.includes('requires macOS sandbox')) {
      return simWorldFailure(`mixed skipped test must remain unmeasured: ${JSON.stringify(rows)}`);
    }
    return { ok: true };
  },
}];
