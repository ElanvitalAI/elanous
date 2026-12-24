import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'GOAL-FU-MAIN-C47FE8C75AD0596E663A-PROOF';
const root = resolve(import.meta.dir, '../../../..');
const testFile = 'src/ux-sim/sim-world/supervisors/TRAIN-INDIVIDUAL-HOST-SLOT-RESERVE.test.ts';
const testName = 'R7-3 · the first host never frees: the check gives up its wait there early and passes on the second host inside the deadline';

function runTest(file: string) {
  const result = spawnSync(process.execPath, ['test', file, '-t', testName], { cwd: root, encoding: 'utf8', timeout: 60_000 });
  return { status: result.status, error: result.error?.message, output: `${result.stdout ?? ''}\n${result.stderr ?? ''}` };
}

export function namedResult(status: number | null, output: string, expected: 'pass' | 'fail'): boolean {
  if (expected === 'pass') return status === 0 && /^\s*1 pass\s*$/m.test(output) && /^\s*0 fail\s*$/m.test(output);
  return status === 1 && output.includes(`(fail) ${testName} `) && /^\s*0 pass\s*$/m.test(output) && /^\s*1 fail\s*$/m.test(output);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'The named host-slot recovery test passes and its capacity repair is necessary',
  async run(ctx) {
    const current = runTest(testFile);
    if (current.error || !namedResult(current.status, current.output, 'pass'))
      return simWorldFailure(`exit=${current.status}; error=${current.error ?? 'none'}\n${current.output.slice(-6000)}`, 'named recovery test did not pass');

    // Isolated copy: restore the old live 21 GB allowance without modifying the checkout.
    // Imports still resolve to the real production modules, not test-generated answers.
    const sourcePath = resolve(root, testFile);
    const source = readFileSync(sourcePath, 'utf8');
    const fixed = 'memGb: { gates: 4, ratchet: 9, tsc: 9, isolation: 3 }';
    if (source.split(fixed).length !== 2) return simWorldFailure('capacity fixture not found exactly once', 'cannot apply repair removal');
    const old = source.replace(fixed, 'memGb: { gates: 4, ratchet: 9, tsc: 21, isolation: 3 }')
      .replace(/(from\s+['"])(\.[^'"]+)(['"])/g, (_match, prefix: string, path: string, suffix: string) => `${prefix}${resolve(dirname(sourcePath), path)}${suffix}`);
    const dir = mkdtempSync(join(ctx.universeRoot, 'slot-mutation-'));
    try {
      const copy = join(dir, 'slot-mutation.test.ts');
      writeFileSync(copy, old);
      const mutation = runTest(copy);
      if (mutation.error || !namedResult(mutation.status, mutation.output, 'fail'))
        return simWorldFailure(`exit=${mutation.status}; error=${mutation.error ?? 'none'}\n${mutation.output.slice(-6000)}`, 'repair removal did not reproduce the named failure');
      ctx.recorder.event('recovery.named-test', { testFile, testName, current: '1 pass / 0 fail', repairRemoved: '0 pass / 1 fail' });
      return { ok: true };
    } finally { rmSync(dir, { recursive: true, force: true }); }
  },
}];
