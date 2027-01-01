import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runPolicyConstantsGate } from '../../../../scripts/ratchets/policy-constants.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SHARED-RED-B8B8AA05E2F06D28E196FA2B-PROOF',
  title: 'Policy constants ratchet preserves unrelated changes',
  async run(ctx) {
    const repo = resolve(import.meta.dir, '../../../..');
    const check = spawnSync(process.execPath, ['test', 'test/rules-contract.test.ts', '-t', 'the repo adds no new policy-shaped constant in src/'], { cwd: repo, encoding: 'utf8', timeout: 120_000 });
    const output = `${check.stdout ?? ''}\n${check.stderr ?? ''}`;
    if (check.status !== 0 || !output.includes('1 pass') || !output.includes('0 fail')) {
      return { ok: false, diff: `Named ratchet check failed or was not measured: ${check.error?.message ?? output.slice(-2000)}` };
    }

    const root = join(ctx.universeRoot, 'policy-proof');
    mkdirSync(join(root, 'src'), { recursive: true });
    mkdirSync(join(root, 'scripts/ratchets'), { recursive: true });
    writeFileSync(join(root, 'scripts/ratchets/policy-constants.baseline.json'), '{"threshold":{},"place":{}}\n');
    const repaired = join(root, 'src/repaired.ts');
    const unrelated = join(root, 'src/unrelated.ts');
    const original = 'export const greeting = "unrelated change";\n';
    writeFileSync(unrelated, original);
    const gate = () => {
      const messages: string[] = [];
      const rc = runPolicyConstantsGate({ cwd: root, log: m => messages.push(m), error: m => messages.push(m) });
      return { rc, text: messages.join('\n') };
    };
    writeFileSync(repaired, 'export const RETRY_LIMIT = 3;\n');
    const red = gate();
    if (red.rc !== 1 || !red.text.includes('src/repaired.ts: threshold 1 > 0')) return { ok: false, diff: `New policy constant was not rejected: ${JSON.stringify(red)}` };
    writeFileSync(repaired, 'export const retryLimit = policy.retryLimit;\n');
    const green = gate();
    if (green.rc !== 0 || green.text !== '[policy-constants-gate] PASS no new policy-shaped constant in src/') return { ok: false, diff: `Repaired tree did not pass: ${JSON.stringify(green)}` };
    if (readFileSync(unrelated, 'utf8') !== 'export const greeting = "unrelated change";\n') return { ok: false, diff: 'Unrelated PR change was altered' };
    ctx.recorder.event('policy-ratchet', { namedCheckPass: true, rejected: red.rc, repaired: green.rc, unrelatedPreserved: true });
    return { ok: true };
  },
}];
