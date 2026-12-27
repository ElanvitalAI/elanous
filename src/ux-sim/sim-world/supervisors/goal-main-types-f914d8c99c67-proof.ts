// GOAL-MAIN-TYPES-F914D8C99C67-PROOF — the five scenario tests use the recorder contract without escape hatches.
import { readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const root = resolve(import.meta.dir, '../../../..');
const files = [
  'src/ux-sim/sim-world/ops/doctor-remedy-catalog.sim.test.ts',
  'src/ux-sim/sim-world/supervisors/goal-elan-gap-run-doctor-445d1ec56bae45f8-proof.sim.test.ts',
  'src/ux-sim/sim-world/supervisors/GOAL-RTCU-COMPANY-WIDE-COMMAND-PROOF.sim.test.ts',
  'src/ux-sim/sim-world/supervisors/GOAL-RTCU-VM-RESULT-ONLY-IMPORT-PROOF.sim.test.ts',
  'src/ux-sim/sim-world/supervisors/JUDGE-NO-ROWS-NO-SIGN.sim.test.ts',
] as const;
const testFiles = files.slice(0, 4);
const forbidden = /\bas unknown as\b|\bas\s+SimWorldScenarioContext\[['"]recorder['"]\]|@ts-ignore|\bany\b|\]!(?=[.(])/;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-F914D8C99C67-PROOF',
  title: 'Scenario tests satisfy the real SimWorld recorder contract',
  engines: ['legacy'],
  async run(ctx) {
    const config = join(ctx.universeRoot, 'main-types-tsconfig.json');
    writeFileSync(config, JSON.stringify({
      extends: join(root, 'tsconfig.json'),
      compilerOptions: { typeRoots: [join(root, 'node_modules/@types'), join(root, 'node_modules')] },
      include: [],
      files: files.map(file => join(root, file)),
    }));

    for (const file of files) {
      const lines = readFileSync(join(root, file), 'utf8').split(/\r?\n/u);
      const lineIndex = lines.findIndex(line => forbidden.test(line));
      const line = lines.at(lineIndex);
      if (lineIndex >= 0 && line !== undefined) {
        return simWorldFailure(`unsafe type escape: ${file}:${lineIndex + 1}: ${line.trim()}`, 'unsafe-type-escape');
      }
    }

    const typecheck = spawnSync(join(root, 'node_modules/.bin/tsgo'), ['--project', config, '--noEmit', '--pretty', 'false'], {
      cwd: root, encoding: 'utf8', timeout: 120_000, maxBuffer: 16 * 1024 * 1024,
    });
    const typeOutput = `${typecheck.stdout ?? ''}${typecheck.stderr ?? ''}`;
    if (typecheck.error || typecheck.signal || typecheck.status === null) {
      return simWorldFailure(`compiler did not complete: ${typecheck.error?.message ?? typecheck.signal ?? 'unknown'}`, 'compiler-failed');
    }
    const typeErrors = typeOutput.split(/\r?\n/u).filter(line => files.some(file => line.includes(`${file}(`)) && line.includes('error TS'));
    if (typeErrors.length) return simWorldFailure(typeErrors.join(' | '), 'fixture-type-errors');
    if (typecheck.status !== 0) return simWorldFailure(`compiler failed: ${typeOutput.slice(0, 2000)}`, 'compiler-failed');

    const tests = spawnSync(process.execPath, ['test', ...testFiles], {
      cwd: root,
      encoding: 'utf8',
      timeout: 180_000,
      maxBuffer: 16 * 1024 * 1024,
      env: process.env,
    });
    const testOutput = `${tests.stdout ?? ''}${tests.stderr ?? ''}`;
    if (tests.error || tests.signal || tests.status === null) {
      return simWorldFailure(`scenario tests did not complete: ${tests.error?.message ?? tests.signal ?? 'unknown'}`, 'scenario-tests-failed');
    }
    const summary = /Ran (\d+) tests across 4 files\./u.exec(testOutput);
    if (tests.status !== 0 || !summary || Number(summary[1]) < 1 || !/\b0 fail\b/u.test(testOutput)) {
      return simWorldFailure(`scenario tests failed: ${testOutput.slice(-2000)}`, 'scenario-tests-failed');
    }

    ctx.recorder.event('main-types.scenario-tests', { checkedFiles: 5, executedFiles: testFiles.length, testsPassed: Number(summary[1]), compilerPassed: true, scenariosPassed: true });
    ctx.recorder.event('simkit.metric', { tasks: 5, completed: 5, hints: 0, calls: 5 });
    return { ok: true };
  },
}];
