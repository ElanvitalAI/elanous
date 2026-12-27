// GOAL-CLEAR-SUITE-E9A091A09EA5-PROOF — verify focused contracts in an isolated universe.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
export const focusedSucceeded = (result: { status: number | null; output: string }): boolean =>
  result.status === 0 && /(?:^|\n)\s*[1-9]\d* pass\s*$/mu.test(result.output)
  && /(?:^|\n)\s*0 fail\s*$/mu.test(result.output)
  && !/(?:^|\n)\s*[1-9]\d* fail\b/u.test(result.output);

const runFocused = (home: string, file: string, testName?: string) => {
  const args = ['test', file];
  if (testName) args.push('-t', testName);
  const result = spawnSync('bun', args, { cwd: repo, encoding: 'utf8', env: { ...process.env, HOME: home } });
  return { status: result.status, output: `${result.stdout ?? ''}\n${result.stderr ?? ''}` };
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CLEAR-SUITE-E9A091A09EA5-PROOF',
  title: 'Focused contracts stay green in an isolated universe',
  async run(ctx) {
    const isolatedHome = join(ctx.universeRoot, 'home');
    mkdirSync(isolatedHome, { recursive: true });
    const ledger = runFocused(isolatedHome, 'src/ux-sim/device-ledger-coverage.test.ts');
    const hostSlot = runFocused(isolatedHome, 'scripts/ci-typecheck-main-delta.test.ts', 'both compilers use the host slot runner while keeping their own working trees');
    const graphRunner = runFocused(isolatedHome, 'scripts/graph-contract-flow.test.ts', 'keeps every target runner declaration equal to shared or called-unit entry inputs');
    const graphDebt = runFocused(isolatedHome, 'scripts/graph-contract-flow.test.ts', '계약 없는 그래프 목록이');
    const expectedMainFailures = {
      ledger: 'src/ux-sim/device-ledger-coverage.test.ts > every device-shaped file under src/ux-sim is in the device ledger',
      runner: 'scripts/graph-contract-flow.test.ts > graph-contract-flow > keeps every target runner declaration equal to shared or called-unit entry inputs',
    };
    const checks = [
      ['ledger', focusedSucceeded(ledger)],
      ['hostSlot', focusedSucceeded(hostSlot)],
      ['runner', focusedSucceeded(graphRunner)],
      ['debt', focusedSucceeded(graphDebt)],
    ] as const;
    ctx.recorder.event('clear-suite.main-failures', { expectedMainFailures, reproducedByScene: false });
    ctx.recorder.event('clear-suite.verified-fixes', { checks: checks.map(([name, green]) => ({ name, green })), isolatedHome });
    const failed = checks.filter(([, green]) => !green).map(([name]) => name);
    if (failed.length) return simWorldFailure(`focused checks red: ${failed.join(', ')}`, `focused checks red: ${failed.join(', ')}`);
    writeFileSync(join(ctx.universeRoot, 'proof.json'), JSON.stringify({ expectedMainFailures, checks: checks.map(([name, green]) => ({ name, green: Boolean(green) })) }));
    return { ok: true };
  },
}];
