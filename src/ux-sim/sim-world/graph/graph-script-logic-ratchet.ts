// Done when: direct LLM CLI calls in demo scripts and packs are detected as violations.
// Done when: multi-step operational scripts are detected, while a single graph invocation is clean.
// Done when: new findings are ratcheted independently of existing debt and the gate directs authors to graph nodes or YAML policy.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { inScope, inspectScript, regressions } from '../../../../test/support/graph-script-logic-ratchet.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GRAPH-SCRIPT-LOGIC-RATCHET',
  title: 'Detect direct LLM CLI calls and multi-step script logic',
  async run(ctx) {
    const fixtures = [
      ['scripts/demo/real1.sh', 'claude -p "hello"\n'],
      ['packs/example/run.py', 'subprocess.run(["claude", "-p", prompt])\n'],
      ['scripts/ops/run.ts', "await execFile('fetch', []);\nawait execFile('publish', []);\n"],
      ['scripts/demo/run.sh', 'elanous graph run demo.yaml\n'],
    ] as const;
    const findings: string[][] = [];
    for (const [path, source] of fixtures) {
      const file = join(ctx.universeRoot, path);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, source);
      findings.push(inScope(path) ? inspectScript(path, readFileSync(file, 'utf8')) : ['out of scope']);
    }
    const gateSource = readFileSync(new URL('../../../../test/graph-script-logic-ratchet.test.ts', import.meta.url), 'utf8');
    const checks = [
      { name: 'direct LLM CLI calls', actual: findings.slice(0, 2), expected: [['direct LLM CLI invocation'], ['direct LLM CLI invocation']] },
      { name: 'multi-step and graph invocation', actual: findings.slice(2), expected: [['multiple process steps'], []] },
      { name: 'incremental debt and graph guidance', actual: [regressions(['direct LLM CLI invocation'], ['direct LLM CLI invocation', 'multiple process steps']), gateSource.includes('move logic into graph nodes or YAML policy')], expected: [['multiple process steps'], true] },
    ];
    for (const check of checks) {
      ctx.recorder.event('graph-script-logic-ratchet:check', check);
      if (JSON.stringify(check.actual) !== JSON.stringify(check.expected)) {
        return { ok: false, reason: check.name, diff: `${check.name}: expected ${JSON.stringify(check.expected)}, got ${JSON.stringify(check.actual)}` };
      }
    }
    return { ok: true };
  },
}];
