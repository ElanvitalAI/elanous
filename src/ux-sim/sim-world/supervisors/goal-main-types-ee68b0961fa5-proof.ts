import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-EE68B0961FA5-PROOF',
  title: 'Recovery mocks satisfy Bun fetch types and preserve refusals',
  async run(ctx) {
    const repo = resolve(import.meta.dir, '../../../..');
    const root = join(ctx.universeRoot, 'recovery-types');
    mkdirSync(root, { recursive: true });
    const files = ['src/kit/compute-grant/gen3d-recover.test.ts', 'src/kit/compute-grant/video-recover.test.ts'];
    const snippets: string[] = [];
    for (const [i, file] of files.entries()) {
      const source = readFileSync(join(repo, file), 'utf8');
      const begin = source.indexOf('    const fetch404: typeof fetch');
      const end = source.indexOf('\n    const clientResult', begin);
      if (begin < 0 || end < 0) return simWorldFailure(`missing fetch404 in ${file}`);
      const snippet = join(root, `${i}.ts`);
      writeFileSync(snippet, 'export {};\ndeclare const foreign: {token: string};\ndeclare const code: string;\n' + source.slice(begin, end) + '\n');
      snippets.push(snippet);
    }
    const types = spawnSync('bun', ['x', 'tsc', '--noEmit', '--skipLibCheck', '--module', 'preserve', '--moduleResolution', 'bundler', '--target', 'esnext', '--types', 'bun', '--typeRoots', join(repo, 'node_modules/@types'), ...snippets], { cwd: repo, encoding: 'utf8', timeout: 30000 });
    if (types.status !== 0) return simWorldFailure(`recovery fetch type check failed: ${types.stdout} ${types.stderr}`);
    const tests = spawnSync('bun', ['test', ...files], { cwd: repo, encoding: 'utf8', timeout: 30000, env: { ...process.env, TMPDIR: root } });
    if (tests.status !== 0 || !tests.stderr.includes(' 0 fail')) return simWorldFailure(`recovery tests failed: ${tests.stdout} ${tests.stderr}`);
    ctx.recorder.event('recovery.fetch-types', { checked: 2, failed: 0 });
    return { ok: true };
  },
}];
