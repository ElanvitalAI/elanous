import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'GOAL-FU-MAIN-5FA3A7D366503E9F7418-PROOF';
const root = resolve(import.meta.dir, '../../../..');
const target = join(root, 'src/ux-sim/sim-world/desktop/practice-pc-fallback.sim.test.ts');
const repair = "readProduct: () => { throw new Error('Unexpected product read'); }, recorder,";

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'Practice PC fallback context typechecks and fails without readProduct',
  async run(ctx) {
    const source = readFileSync(target, 'utf8');
    if (source.split(repair).length !== 2) return simWorldFailure('Expected exactly one readProduct repair', id);
    const dir = mkdtempSync(join(tmpdir(), 'fu-5fa3-proof-'));
    try {
      const mutant = join(dir, 'mutant.ts');
      const rewritten = source.replace(repair, 'recorder,')
        .replace("'./practice-pc-fallback.js'", `'${join(root, 'src/ux-sim/sim-world/desktop/practice-pc-fallback.js')}'`)
        .replace("'../types.js'", `'${join(root, 'src/ux-sim/sim-world/types.js')}'`);
      writeFileSync(mutant, rewritten);
      const compiler = join(root, 'node_modules/.bin/tsc');
      const args = ['--noEmit', '--skipLibCheck', '--strict', '--target', 'ES2022', '--module', 'ESNext', '--moduleResolution', 'bundler', '--typeRoots', join(root, 'node_modules'), '--types', 'bun-types'];
      const run = (file: string) => spawnSync(compiler, [...args, file], { cwd: root, encoding: 'utf8', timeout: 60_000 });
      const good = run(target);
      if (good.error || good.signal || good.status !== 0) return simWorldFailure(`Target typecheck failed: ${good.error?.message ?? good.stderr} ${good.stdout}`, id);
      const bad = run(mutant);
      if (bad.error || bad.signal || bad.status !== 2 || !bad.stdout.includes("Property 'readProduct' is missing") || !bad.stdout.includes('SimWorldScenarioContext')) {
        return simWorldFailure(`Mutant did not reproduce missing readProduct: ${bad.error?.message ?? bad.stderr} ${bad.stdout}`, id);
      }
      const test = spawnSync(process.execPath, ['test', target], { cwd: root, encoding: 'utf8', timeout: 60_000 });
      if (test.error || test.signal || test.status !== 0 || !/\b1 pass\b/.test(test.stderr) || !/\b0 fail\b/.test(test.stderr)) return simWorldFailure(`Target test failed: ${test.error?.message ?? test.stderr}`, id);
      ctx.recorder.event('fu-5fa3-proof', { targetTypecheck: good.status, mutantTypecheck: bad.status, targetTest: test.status });
      return { ok: true };
    } finally { rmSync(dir, { recursive: true, force: true }); }
  },
}];
