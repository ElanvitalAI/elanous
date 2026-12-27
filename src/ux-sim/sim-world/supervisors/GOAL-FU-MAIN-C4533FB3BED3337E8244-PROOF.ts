import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'GOAL-FU-MAIN-C4533FB3BED3337E8244-PROOF';
const repo = resolve(import.meta.dir, '../../../..');
const source = 'src/ux-sim/sim-world/land/train-gates-without-types.ts';
const tests = 'src/ux-sim/sim-world/land/train-gates-without-types.test.ts';
const fixed = "NODE_ENV: 'test', ";

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'The real spawn call typechecks with Next environment types and fails without its test environment',
  async run(ctx) {
    const text = readFileSync(join(repo, source), 'utf8');
    const calls = text.split('\n').filter(line => line.includes("const r = spawnSync('bash', ['-s'"));
    if (calls.length !== 1 || calls[0]!.split(fixed).length !== 2) return simWorldFailure('Expected exactly one repaired spawn call and NODE_ENV literal', id);
    const scratch = join(ctx.universeRoot, 'typecheck');
    mkdirSync(scratch, { recursive: true });
    symlinkSync(join(repo, 'node_modules'), join(scratch, 'node_modules'), 'dir');
    const fixture = join(scratch, 'call.ts');
    const check = (call: string) => {
      writeFileSync(fixture, `import { spawnSync } from 'node:child_process';\nimport { readFileSync } from 'node:fs';\ndeclare const head: string, main: string, part: 'fast' | 'gates', home: string, SCRIPT: string;\n${call}\n`);
      const r = spawnSync(process.execPath, [join(repo, 'node_modules/typescript/bin/tsc'), '--noEmit', '--pretty', 'false', '--strict', '--skipLibCheck', '--target', 'ES2022', '--module', 'ESNext', '--moduleResolution', 'bundler', '--types', 'bun-types', join(repo, 'types/next-process-env-mirror.d.ts'), fixture], { cwd: scratch, encoding: 'utf8', timeout: 60000 });
      return { status: r.status, output: `${r.stdout ?? ''}\n${r.stderr ?? ''}`, error: r.error?.message };
    };
    const green = check(calls[0]!);
    if (green.status !== 0 || green.error) return simWorldFailure(`C1: scoped real call did not typecheck: ${JSON.stringify(green)}`, id);
    const red = check(calls[0]!.replace(fixed, ''));
    if (red.status !== 2 || red.error || !/error TS2769: No overload matches this call/.test(red.output) || !/NODE_ENV/.test(red.output)) return simWorldFailure(`E1: removing NODE_ENV did not restore TS2769: ${JSON.stringify(red)}`, id);
    const run = spawnSync(process.execPath, ['test', tests], { cwd: repo, encoding: 'utf8', timeout: 120000 });
    const output = `${run.stdout ?? ''}\n${run.stderr ?? ''}`;
    if (run.status !== 0 || run.error || !/\b12 pass\b/.test(output) || !/\b0 fail\b/.test(output)) return simWorldFailure(`U1: focused runtime tests not green: ${output}`, id);
    ctx.recorder.event('fu-main-c4533fb3.verified', { source, scopedTypecheck: 'green', mutation: 'TS2769', tests, pass: 12, fail: 0 });
    return { ok: true };
  },
}];
