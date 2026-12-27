import { afterAll, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { CLOSED_FOLDER as F, assertAppSourceOpen, closedCallers, closedNames, closedParts, loadClosedPart } from './closed-folder.js';
import { entryFiles } from './version/compiled-cli-build.js';

const root = mkdtempSync(join(tmpdir(), 'closed-folder-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const put = (path: string, body: string): void => { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), body); };
cpSync(join(import.meta.dir, 'closed-folder.ts'), join(root, 'src/closed-folder.ts'), { recursive: true });
put('graphs/policies/cli-lazy-import.yaml', 'routes: []\n');
put('src/box.ts', 'export const box: { calls: number } = { calls: 0 };\n');
put('src/main.ts', `import { box } from './box.js';\nimport { loadClosedPart } from './closed-folder.js';
const part = await loadClosedPart<{ hello(): string }>('members/part');
console.log(part ? part.hello() : 'not here', box.calls);\n`);

test('without the folder the feature is not there, with it the part runs, also in the compiled CLI', async () => {
  const source = () => spawnSync(process.execPath, ['src/main.ts'], { cwd: root, encoding: 'utf8' });
  expect(await loadClosedPart('members/part', root)).toBeNull();
  expect(source().stdout).toBe('not here 0\n');
  expect(entryFiles(root, ['src/main.ts'])).toEqual(['src/main.ts']);

  put('proprietary/members/part.ts', `import { box } from '../../src/box.js';\nexport const hello = (): string => { box.calls += 1; return 'closed part'; };\n`);
  put('proprietary/members/part.test.ts', '');
  expect(source().stdout).toBe('closed part 1\n');
  const entries = entryFiles(root, ['src/main.ts']);
  expect(entries).toEqual(['proprietary/members/part.ts', 'src/main.ts']);
  // The same switches as the build at install time. A part that is only on disk cannot import what is compiled in.
  put('ts.json', '{"compilerOptions":{"target":"ES2022","module":"ESNext","moduleResolution":"bundler","strict":true,"skipLibCheck":true,"noCheck":true}}');
  const compiled = (files: string[]) => {
    const built = spawnSync(process.execPath, ['compile', '--compile-in-place', '--no-compile-runtime', '--aot-allow-code-from-disk', '--tsconfig-override=ts.json', '--outfile', 'cli.bin', 'src/main.ts', ...files], { cwd: root, encoding: 'utf8' });
    expect({ status: built.status, stderr: built.status ? built.stderr : '' }).toEqual({ status: 0, stderr: '' });
    return spawnSync(process.execPath, ['--aot-program-file=cli.bin'], { cwd: root, encoding: 'utf8' });
  };
  expect(compiled(entries).stdout).toBe('closed part 1\n');
  expect(compiled([]).stderr).toContain("can't import files that were compiled into this executable");
}, 120_000);

test('a part that is there but broken is an error, never «not here»; a name cannot leave the folder', async () => {
  put(`${F}/broken.ts`, `import './gone.js';\n`);
  await expect(loadClosedPart('broken', root)).rejects.toThrow();
  await expect(loadClosedPart('../src/box', root)).rejects.toThrow('not a part name');
});

test('names and callers: any depth, any import form; words, the loader and other folders do not count', () => {
  expect(closedNames(['package/proprietary/a.ts', 'apps\\proprietary\\b.js', 'src/proprietary-notes.ts', 'src/a.ts'])).toEqual(['package/proprietary/a.ts', 'apps\\proprietary\\b.js']);
  const text: Record<string, string> = {
    'src/a.ts': `import { x } from '../${F}/x.js';`, 'src/b.ts': `const x = await import("../../${F}/deep/x.js");`,
    'src/c.ts': `// proprietary/x.ts\nawait loadClosedPart('x');`, 'src/d.ts': `const p = '../${F}-notes/x.js';`, 'src/e.md': `'../${F}/x.js'`,
  };
  expect(closedCallers(Object.keys(text), (file) => text[file]!)).toEqual(['src/a.ts', 'src/b.ts']);
});

test('an app build stops when its source names the folder; tests may name it', () => {
  put('src/x.test.ts', `import '../${F}/members/part.js';\n`);
  expect(() => assertAppSourceOpen(root)).not.toThrow();
  put('apps/desktop/src/studio.ts', `import '../../../${F}/members/part.js';\n`);
  expect(() => assertAppSourceOpen(root)).toThrow('apps/desktop/src/studio.ts');
  rmSync(join(root, 'apps'), { recursive: true });
});

test('this repository: no app source names the folder, and every part belongs to the compiled CLI', () => {
  const repo = join(import.meta.dir, '..');
  assertAppSourceOpen(repo);
  const entries = entryFiles(repo, []);
  expect(closedParts(repo).filter((part) => !entries.includes(part))).toEqual([]);
}, 60_000);
