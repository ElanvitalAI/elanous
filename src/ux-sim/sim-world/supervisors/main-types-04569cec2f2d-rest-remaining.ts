// MAIN-TYPES-04569CEC2F2D-REST-REMAINING — verify the repaired release path with the repository compiler.
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const TARGET_FILES = [
  'src/kit/grid/ask-reader.test.ts',
  'src/loop-agent/v3/scale-dispatch-work.ts',
  'src/release-loop/cut-commit.test.ts',
] as const;
function compilerProject(repoRoot: string, universeRoot: string): string {
  mkdirSync(universeRoot, { recursive: true });
  const nodeModules = join(universeRoot, 'node_modules');
  if (!existsSync(nodeModules)) symlinkSync(join(repoRoot, 'node_modules'), nodeModules, 'dir');
  const config = join(universeRoot, 'tsconfig.json');
  writeFileSync(config, JSON.stringify({
    extends: join(repoRoot, 'tsconfig.json'),
    compilerOptions: { noEmit: true },
    files: TARGET_FILES.map((file) => join(repoRoot, file)),
    include: [],
  }));
  return config;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MAIN-TYPES-04569CEC2F2D-REST-REMAINING',
  title: 'Main type errors are absent at their real release path',
  async run(ctx) {
    const repoRoot = resolve(import.meta.dir, '../../../..');
    const project = compilerProject(repoRoot, ctx.universeRoot);
    const compiler = join(repoRoot, 'node_modules/.bin/tsgo');
    if (!existsSync(compiler)) return simWorldFailure(`compiler missing: ${compiler}`, 'compiler missing');
    const result = spawnSync(compiler, ['--project', project, '--pretty', 'false'], {
      cwd: repoRoot, encoding: 'utf8', timeout: 120_000, maxBuffer: 16 * 1024 * 1024,
    });
    if (result.error || result.signal || result.status === null) {
      return simWorldFailure(`compiler did not complete: ${result.error?.message ?? result.signal ?? 'unknown'}`, 'compiler incomplete');
    }
    const output = `${result.stdout ?? ''}${result.stderr ?? ''}`;
    const diagnostics = output.split(/\r?\n/u).filter((line) => /error TS\d+:/.test(line));
    const counts = TARGET_FILES.map((file) => diagnostics.filter((line) => line.includes(file)).length);
    ctx.recorder.event('main-types.typecheck', { status: result.status, counts, diagnostics });
    if (result.status !== 0 || diagnostics.length > 0) {
      return simWorldFailure(`typecheck failed: ${diagnostics.join(' | ') || `exit ${result.status}`}`, 'type diagnostics remain');
    }
    if (counts.some((count) => count !== 0)) return simWorldFailure(`target diagnostics remain: ${counts.join(',')}`, 'type diagnostics remain');
    ctx.recorder.event('simkit.metric', { files: TARGET_FILES.length, diagnostics: 0 });
    return { ok: true };
  },
}];
