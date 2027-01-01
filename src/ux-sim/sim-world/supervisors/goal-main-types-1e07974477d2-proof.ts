import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const fixtures = [
  'src/ux-sim/sim-world/desktop/win-git-bundle.sim.test.ts',
  'src/ux-sim/sim-world/desktop/win-git-worktree-scene.sim.test.ts',
  'src/ux-sim/sim-world/desktop/WIN-INSTALL-OFFLINE-DOCUMENTS.sim.test.ts',
  'src/ux-sim/sim-world/desktop/win-mission-native.sim.test.ts',
  'src/ux-sim/sim-world/desktop/win-native-banner-badges.sim.test.ts',
] as const;
const knownBaselineFiles = [
  'apps/desktop/src/shell/shell-dialog.ts',
  'src/llm/acp-llm/backends.ts',
] as const;

function missingReadProduct(output: string, file: string): boolean {
  const start = output.indexOf(`${file}(`);
  if (start < 0) return false;
  const diagnostic = output.slice(start, start + 600);
  return diagnostic.includes('TS2741: Property \'readProduct\' is missing')
    || diagnostic.includes('TS2345:') && diagnostic.includes('Property \'readProduct\' is missing');
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-1E07974477D2-PROOF',
  title: 'readProduct is provided by every desktop fixture context',
  engines: ['legacy'],
  async run(ctx) {
    const files = fixtures;
    const check = spawnSync(process.execPath, [resolve(import.meta.dir, 'goal-main-types-1e07974477d2-typecheck.ts')],
      { encoding: 'utf8', timeout: 270_000 });
    assert.equal(check.error, undefined, `typecheck failed to start: ${check.error?.message}`);
    assert.equal(check.status, 0, `typecheck failed: ${check.stderr || check.signal || check.status}`);
    assert.deepEqual(JSON.parse(check.stdout), files.map(file => ({ file, diagnostics: [] })), 'fixture TypeScript diagnostics');
    for (const file of files) ctx.recorder.event('fixture.read-product.typecheck', { file, errors: 0 });
    assert.throws(() => ctx.readProduct('missing-product-file-for-main-types-proof'), /product file expected an existing file/, 'a failed product read must not pass');
    const config = join(ctx.universeRoot, 'main-types-focused-tsconfig.json');
    writeFileSync(config, JSON.stringify({
      extends: join(repo, 'tsconfig.json'),
      compilerOptions: { typeRoots: [join(repo, 'node_modules')] },
      include: fixtures.map(file => join(repo, file)),
    }));
    const compiler = Bun.spawnSync([
      process.execPath,
      join(repo, 'node_modules/typescript/bin/tsc'),
      '--noEmit', '--pretty', 'false', '--project', config,
    ], {
      cwd: repo,
      stdout: 'pipe',
      stderr: 'pipe',
      env: { ...process.env, NODE_OPTIONS: '--max-old-space-size=8192' },
    });
    const output = `${compiler.stdout.toString()}${compiler.stderr.toString()}`;
    if (compiler.exitCode === null) return simWorldFailure('focused TypeScript check timed out');
    if (!output.trim() && compiler.exitCode !== 0) return simWorldFailure(`focused TypeScript check returned no diagnostics (exit ${compiler.exitCode})`);

    const targets = fixtures.filter(file => missingReadProduct(output, file));
    if (targets.length) return simWorldFailure(`readProduct type diagnostic in ${targets.join(', ')}`);
    const diagnostics = output.split('\n').filter(line => line.includes(': error TS'));
    const unexpected = diagnostics.find(line => !knownBaselineFiles.some(file => line.includes(file)));
    if (unexpected) return simWorldFailure(`unexpected focused TypeScript diagnostic: ${unexpected}`);
    if (compiler.exitCode !== 0) {
      ctx.recorder.event('typecheck.baseline', { exitCode: compiler.exitCode, files: knownBaselineFiles });
    }
    ctx.recorder.event('typecheck.readProduct', { files: fixtures, targetDiagnostics: 0 });
    return { ok: true };
  },
}];
