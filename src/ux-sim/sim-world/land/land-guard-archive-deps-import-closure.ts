import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { archivedPaths, mainSrcEntries, outside, relativeClosure, type Files } from '../../../land-guard/archive-deps.js';
import type { SimWorldScenario } from '../types.js';

const root = resolve(import.meta.dir, '../../../..');
const graphPath = join(root, 'graphs/ops/direct-land.yaml');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-GUARD-ARCHIVE-DEPS-IMPORT-CLOSURE',
  title: 'Archived land guard imports form a closed runtime',
  async run(ctx) {
    const graph = readFileSync(graphPath, 'utf8');
    const paths = archivedPaths(graph);
    const entries = mainSrcEntries(graph);
    const disk: Files = { exists: p => existsSync(join(root, p)), read: p => readFileSync(join(root, p), 'utf8') };
    const closures = entries.map(entry => relativeClosure(disk, entry));
    const missing = outside(paths, closures.flatMap(closure => closure.files));
    const unresolved = closures.flatMap(closure => closure.unresolved);
    const entry = entries.find(item => item.startsWith('src/land-guard/'));
    ctx.recorder.event('archive-closure', { entries, paths, missing, unresolved, entry });
    if (paths.length === 0 || entries.length === 0 || !entry || missing.length !== 0 || unresolved.length !== 0) {
      return { ok: false, reason: 'guard import closure escapes archive', diff: JSON.stringify({ entry, missing, unresolved }) };
    }

    const syntheticSrc: Record<string, string> = {
      'src/land-guard/guard.ts': [
        "import '../outside/setup.js';",
        "export { x } from '../outside/reexport.js';",
        "import type { T } from '../outside/types.js';",
        "const m = await import('../outside/dynamic.js');",
        "import { y } from './missing.js';",
        "import { z } from 'yaml';",
        'export const g = [m, y, z];',
      ].join('\n'),
      'src/outside/setup.ts': '',
      'src/outside/reexport.ts': 'export const x = 1;',
      'src/outside/dynamic.ts': '',
      'src/outside/types.ts': '',
    };
    const syntheticFiles: Files = { exists: p => p in syntheticSrc, read: p => syntheticSrc[p]! };
    const syntheticClosure = relativeClosure(syntheticFiles, 'src/land-guard/guard.ts');
    const syntheticOutside = outside(['src/land-guard'], syntheticClosure.files);
    ctx.recorder.event('synthetic-import-kinds', { outside: syntheticOutside, unresolved: syntheticClosure.unresolved });
    if (JSON.stringify(syntheticOutside) !== JSON.stringify(['src/outside/dynamic.ts', 'src/outside/reexport.ts', 'src/outside/setup.ts'])
      || JSON.stringify(syntheticClosure.unresolved) !== JSON.stringify(['src/land-guard/guard.ts → ./missing.js'])) {
      return { ok: false, reason: 'relative import kind closure mismatch', diff: JSON.stringify({ syntheticOutside, unresolved: syntheticClosure.unresolved }) };
    }

    const archive = join(ctx.universeRoot, 'main-src');
    mkdirSync(archive, { recursive: true });
    const tar = spawnSync('git', ['archive', 'HEAD', ...paths], { cwd: root, maxBuffer: 64 * 1024 * 1024 });
    if (tar.status !== 0) return { ok: false, reason: 'git archive failed', diff: tar.stderr.toString() };
    const unpack = spawnSync('tar', ['-x', '-C', archive], { input: tar.stdout });
    if (unpack.status !== 0) return { ok: false, reason: 'archive extraction failed', diff: unpack.stderr.toString() };
    symlinkSync(join(root, 'node_modules'), join(ctx.universeRoot, 'node_modules'), 'dir');
    const repo = join(ctx.universeRoot, 'repo');
    mkdirSync(repo);
    const env = { ...process.env, GIT_AUTHOR_NAME: 'sim', GIT_AUTHOR_EMAIL: 'sim@example.test', GIT_COMMITTER_NAME: 'sim', GIT_COMMITTER_EMAIL: 'sim@example.test' };
    const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, env, encoding: 'utf8' }).trim();
    git('init', '-q', '-b', 'main');
    writeFileSync(join(repo, 'fixture.txt'), 'safe\n');
    git('add', 'fixture.txt');
    git('commit', '-qm', 'fixture');
    const guard = spawnSync('bun', [join(archive, entry), 'main', 'main', '--repo', repo], { cwd: repo, encoding: 'utf8' });
    ctx.recorder.event('guard-entry', { status: guard.status, stdout: guard.stdout, stderr: guard.stderr });
    if (guard.status !== 0) return { ok: false, reason: 'archived guard failed to run', diff: JSON.stringify({ status: guard.status, stdout: guard.stdout, stderr: guard.stderr }) };
    return { ok: true };
  },
}];
