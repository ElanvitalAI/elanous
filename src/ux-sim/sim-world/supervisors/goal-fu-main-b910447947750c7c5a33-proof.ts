import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const root = resolve(import.meta.dir, '../../../..');
const test = 'src/ux-sim/sim-world/desktop/rtcu-chat-voice-screen-repair-entry.sim.test.ts';
const id = 'GOAL-FU-MAIN-B910447947750C7C5A33-PROOF';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id, title: 'Desktop repair entry typecheck recovery',
  async run(ctx) {
    const scratch = mkdtempSync(join(ctx.universeRoot, 'typeproof-'));
    // A sibling copy preserves the original test's relative imports without editing it.
    const copy = join(root, 'src/ux-sim/sim-world/desktop', `.recovery-${crypto.randomUUID()}.sim.test.ts`);
    try {
      const tests = spawnSync(process.execPath, ['test', test], { cwd: root, encoding: 'utf8', timeout: 120000 });
      const output = tests.stdout + tests.stderr;
      if (tests.error || tests.signal || tests.status !== 0 || !/\b5 pass\b/.test(output) || !/\b0 fail\b/.test(output))
        return simWorldFailure(`focused test failed: ${tests.error?.message ?? tests.signal ?? output.slice(-4000)}`, 'focused-test');
      const config = join(scratch, 'tsconfig.json');
      const check = (file: string) => {
        writeFileSync(config, JSON.stringify({ extends: join(root, 'tsconfig.json'), compilerOptions: { noEmit: true, typeRoots: [join(root, 'node_modules/@types'), join(root, 'node_modules')] }, include: [file] }));
        return spawnSync(join(root, 'node_modules/.bin/tsgo'), ['-p', config], { cwd: root, encoding: 'utf8', timeout: 120000, maxBuffer: 16 * 1024 * 1024 });
      };
      const types = check(join(root, test));
      if (types.error || types.signal || types.status !== 0)
        return simWorldFailure(`targeted typecheck failed: ${types.error?.message ?? types.signal ?? (types.stdout + types.stderr).slice(0, 4000)}`, 'typecheck');
      const original = readFileSync(join(root, test), 'utf8');
      const repair = "readProduct: () => { throw new Error('Unexpected product read'); }, ";
      if (original.split(repair).length !== 2) return simWorldFailure('Expected one readProduct repair to remove', 'mutation');
      writeFileSync(copy, original.replace(repair, ''));
      const mutated = check(copy);
      const diagnostic = mutated.stdout + mutated.stderr;
      if (mutated.error || mutated.signal || mutated.status === 0 || !/TS2345|TS2741/.test(diagnostic) || !/Property 'readProduct' is missing/.test(diagnostic))
        return simWorldFailure(`mutation did not reproduce missing readProduct: ${mutated.error?.message ?? mutated.signal ?? diagnostic.slice(0, 4000)}`, 'mutation');
      ctx.recorder.event('desktop.recovery', { tests: 5, typecheck: 'passed', mutation: 'missing readProduct' });
      return { ok: true };
    } finally { rmSync(copy, { force: true }); rmSync(scratch, { recursive: true, force: true }); }
  },
}];
