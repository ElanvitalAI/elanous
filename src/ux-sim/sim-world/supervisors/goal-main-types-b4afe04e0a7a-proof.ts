// Focused compiler proof for the five desktop contexts named in MAIN-TYPES-B4AFE04E0A7A.
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { productReader } from '../product-files.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const root = resolve(import.meta.dir, '../../../..');
const files = [
  'src/ux-sim/sim-world/desktop/win-onboard-doctor-rows.sim.test.ts',
  'src/ux-sim/sim-world/desktop/win-onboard-user-path-expand-sz.sim.test.ts',
  'src/ux-sim/sim-world/desktop/win-path-korean-onedrive.sim.test.ts',
  'src/ux-sim/sim-world/desktop/win-plugin-scene.sim.test.ts',
  'src/ux-sim/sim-world/desktop/win-policy-path-baked.sim.test.ts',
] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-B4AFE04E0A7A-PROOF',
  title: 'Desktop scenario contexts satisfy the required product reader',
  async run(ctx) {
    const seen = new Set<string>();
    const read = productReader(ctx.universeRoot, ctx.recorder, seen);
    let message = '';
    try { read('missing-product.ts'); } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }
    if (message !== 'product file expected an existing file, observed "missing-product.ts"' || seen.size !== 0) {
      return simWorldFailure(`Failed read was not reported: ${JSON.stringify(message)}, seen=${seen.size}`, 'read-failure');
    }
    const project = join(ctx.universeRoot, 'focused-tsconfig.json');
    writeFileSync(project, JSON.stringify({ extends: join(root, 'tsconfig.json'), compilerOptions: {
      typeRoots: [join(root, 'node_modules/@types'), join(root, 'node_modules')],
    }, include: [], files: files.map(file => join(root, file)) }));
    const result = spawnSync(join(root, 'node_modules/.bin/tsgo'), ['--project', project, '--noEmit', '--pretty', 'false'], {
      cwd: root, encoding: 'utf8', timeout: 120000, maxBuffer: 16 * 1024 * 1024,
    });
    if (result.error || result.signal || result.status === null) {
      return simWorldFailure(`Compiler did not complete: ${result.error?.message ?? result.signal ?? 'unknown'}`, 'compiler-failure');
    }
    const lines = (result.stdout + result.stderr).trim().split(/\r?\n/u).filter(Boolean);
    const ours = lines.filter(line => files.some(file => line.startsWith(`${file}(`)));
    if (ours.length !== 0) return simWorldFailure(`Fixture diagnostics: ${ours.join(' | ')}`, 'fixture-type-errors');
    // The optional Electron dependency is absent on this host; every other failure is reported.
    const unexpected = lines.filter(line => !/^apps\/desktop\/src\/shell\/shell-dialog\.ts\(4,40\): error TS2307: Cannot find module 'electron' or its corresponding type declarations\.$/u.test(line));
    if (unexpected.length || (result.status !== 0 && lines.length === 0)) {
      return simWorldFailure(`Compiler failure: ${unexpected.join(' | ') || result.status}`, 'compiler-failure');
    }
    ctx.recorder.event('fixture-typecheck', { fixtures: 5, fixtureDiagnostics: 0, compilerStatus: result.status, otherDiagnostics: lines });
    return { ok: true };
  },
}];
