import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { productReader } from '../product-files.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { simWorldScenarios as desktopFixtureProof } from './goal-main-types-aa1c2b9f8080-proof.js';

const root = resolve(import.meta.dir, '../../../..');
const files = [
  'src/ux-sim/sim-world/desktop/office-helpdesk-driver-reinstall.sim.test.ts',
  'src/ux-sim/sim-world/desktop/onboard-elevate-wsl.sim.test.ts',
  'src/ux-sim/sim-world/desktop/practice-pc-fallback.sim.test.ts',
  'src/ux-sim/sim-world/desktop/release-sign-notarize-receipt.sim.test.ts',
  'src/ux-sim/sim-world/desktop/rtcu-chat-voice-screen-repair-entry.sim.test.ts',
];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-E32ECDA0262E-PROOF',
  title: 'Desktop fixture product reader type contract — Desktop scenario contexts require product reads',
  async run(ctx) {
    const proof = desktopFixtureProof[0];
    if (!proof) return simWorldFailure('Desktop fixture proof is missing', 'missing-proof');
    {
      const result = await proof.run(ctx);
      if (!result.ok) return result;
    }

    {
      const seen = new Set<string>();
      const read = productReader(ctx.universeRoot, ctx.recorder, seen);
      let message = '';
      try {
        read('missing-product.ts');
      } catch (error) {
        message = error instanceof Error ? error.message : String(error);
      }
      if (message !== 'product file expected an existing file, observed "missing-product.ts"' || seen.size !== 0) {
        return simWorldFailure(`Missing product read was not rejected: ${JSON.stringify(message)}, seen=${seen.size}`, 'product-read-failure');
      }
    }

    const seen = new Set<string>();
    const read = productReader(ctx.universeRoot, ctx.recorder, seen);
    let failedRead = false;
    try { read('missing-product-file.ts'); } catch (error) {
      failedRead = error instanceof Error && error.message === 'product file expected an existing file, observed "missing-product-file.ts"';
    }
    if (!failedRead || seen.size !== 0) return simWorldFailure('A missing product file must fail without recording a read', 'failed-read');
    const project = join(ctx.universeRoot, 'fixture-project.json');
    writeFileSync(project, JSON.stringify({ extends: join(root, 'tsconfig.json'), compilerOptions: {
      typeRoots: [join(root, 'node_modules/@types'), join(root, 'node_modules')],
    }, include: [], files: files.map(file => join(root, file)) }));
    const result = spawnSync(join(root, 'node_modules/.bin/tsgo'), ['--project', project, '--noEmit', '--pretty', 'false'], {
      cwd: root, encoding: 'utf8', timeout: 120000, maxBuffer: 16 * 1024 * 1024,
    });
    if (result.error || result.signal || result.status === null) return simWorldFailure(`compiler did not complete: ${result.error?.message ?? result.signal ?? 'unknown'}`, 'compiler-failure');
    const lines = (result.stdout + result.stderr).trim().split(/\r?\n/).filter(Boolean);
    const ours = lines.filter(line => files.some(file => line.startsWith(`${file}(`)));
    if (ours.length) return simWorldFailure(`Fixture diagnostics: ${ours.join(' | ')}`, 'fixture-type-errors');
    const other = lines.filter(line => !/^apps\/desktop\/src\/shell\/shell-dialog\.ts\(4,40\): error TS2307: Cannot find module 'electron' or its corresponding type declarations\.$/.test(line));
    if (other.length || (result.status !== 0 && lines.length === 0)) return simWorldFailure(`Unexpected compiler failure: ${other.join(' | ') || result.status}`, 'compiler-failure');
    ctx.recorder.event('fixture-typecheck', { fixtures: 5, fixtureDiagnostics: 0, unrelatedDiagnostics: lines });
    ctx.recorder.event('simkit.metric', { tasks: 2, completed: 2, hints: 0, calls: 1 });
    return { ok: true };
  },
}];
