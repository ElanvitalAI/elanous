import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { remoteScript } from '../../self-implement/gate-remote.js';
import { scenePackageInstallLine, scenePackagesAtCommit, scenePackagesField, withScenePackages } from './scene-packages.js';

const base = { mirror: '/m', commit: 'a'.repeat(40), fetchShas: [], argv: ['bun', '-e', 'x'], installPwa: false };

test('E4-SCENE-DESKTOP-DEPS: remoteScript installs a declared package (scripts off · infra on failure) and nothing when none declared', () => {
  const withPkg = remoteScript({ ...base, installPackages: ['apps/desktop'] });
  expect(withPkg).toContain(`(cd 'apps/desktop' && NODE_ENV=development ELECTRON_SKIP_BINARY_DOWNLOAD=1 bun install --ignore-scripts) >>"$W/setup.log" 2>&1 || infra bun-install-scene-package`);
  expect(withPkg.indexOf('infra bun-install-scene-package')).toBeGreaterThan(withPkg.indexOf('infra bun-install\n'));
  expect(remoteScript(base)).not.toContain('bun-install-scene-package');
  expect(remoteScript({ ...base, installPackages: [] })).not.toContain('bun-install-scene-package');
});

test('E4-SCENE-DESKTOP-DEPS: package dirs are repo-relative package paths only', () => {
  expect(scenePackagesField(undefined)).toEqual([]);
  expect(scenePackagesField(['apps/desktop', 'apps/desktop'])).toEqual(['apps/desktop']);
  for (const bad of [[], 'apps/desktop', ['apps'], ['/abs/x'], ['apps/../x'], ['apps/x;rm'], ['../x'], ["apps/x'y"]]) expect(scenePackagesField(bad)).toBeNull();
  expect(() => scenePackageInstallLine('apps/$(x)')).toThrow();
});

test('E4-SCENE-DESKTOP-DEPS: fail closed — a pack that does not parse, a malformed field or a bad ref is an error with its reason', () => {
  const sha = 'b'.repeat(40);
  const tree = (pack: string) => (args: readonly string[]) => {
    if (args[0] === 'cat-file') return { status: 0, stdout: '' };
    if (args[0] === 'grep') return pack.includes(args[4]!) && args.some((a) => a.includes('/packs/')) ? { status: 0, stdout: `${sha}:src/ux-sim/worlds/packs/w/a.yaml\n` } : { status: 1, stdout: '' };
    if (args[1] === `${sha}:src/ux-sim/worlds/packs/w/a.yaml`) return { status: 0, stdout: pack };
    return { status: 128, stdout: '' };
  };
  expect(scenePackagesAtCommit(tree('scenarios: [ { A'), sha, 'w/A')).toEqual({ error: expect.stringContaining('does not parse') });
  expect(scenePackagesAtCommit(tree('schema: 1\nworld: w\nscenarios:\n  - { id: A, module: m, packages: [../x] }\n'), sha, 'w/A')).toEqual({ error: expect.stringContaining('packages: must be') });
  expect(scenePackagesAtCommit(tree('schema: 1\nworld: w\nscenarios:\n  - { id: A, module: m, packages: [apps/desktop] }\n'), sha, 'w/A')).toEqual({ packages: ['apps/desktop'] });
  expect(scenePackagesAtCommit(tree('schema: 1\nworld: w\nscenarios:\n  - { id: A, module: m, packages: [apps/desktop] }\n'), sha, 'w/a')).toEqual({ packages: ['apps/desktop'] }); // shard name
  expect(scenePackagesAtCommit(tree('schema: 1\nworld: w\nscenarios:\n  - { id: A, module: m }\n'), sha, 'w/Z')).toEqual({ error: expect.stringContaining('no pack shard or scene') });
  expect(scenePackagesAtCommit(tree(''), 'HEAD', 'w/A')).toEqual({ error: expect.stringContaining('full sha') });
  expect(scenePackagesAtCommit(tree(''), sha, 'noslash')).toEqual({ error: expect.stringContaining('<world>/') });
});

test('E4-SCENE-DESKTOP-DEPS: withScenePackages reads once, on the first run (never at creation), and refuses with the reason', () => {
  let reads = 0;
  const git = (args: readonly string[]) => { reads++; return { status: 128, stdout: String(args.length) }; };
  const run = withScenePackages(git, 'c'.repeat(40), 'w/A', () => 'ran', (why) => why);
  expect(reads).toBe(0);
  expect(run([])).toContain('scene package declaration error');
  const after = reads;
  run([]);
  expect(reads).toBe(after);
});

test('E4-SCENE-DESKTOP-DEPS: gate-desk execScene wraps its run callback (the read happens after runNamedScene fetchHead)', () => {
  const src = readFileSync(join(import.meta.dir, '../../kit/gate-desk/live.ts'), 'utf8');
  const body = src.slice(src.indexOf('function execScene('), src.indexOf('function execScene(') + 6000);
  expect(body).toMatch(/run: sp\.withScenePackages\(\(args\) => git\(args\), buildSha, `\$\{world\}\/\$\{scene\}`/u);
  expect(body.indexOf('sp.withScenePackages(')).toBeGreaterThan(body.indexOf('sr.runNamedScene('));
  expect(body).not.toMatch(/scenePackagesAtCommit\(/u);
});


test('Pavilion concept scene declares its desktop dependency for isolated runs', () => {
  const pack = parse(readFileSync(join(import.meta.dir, '../worlds/packs/desktop/PAVILION-CONCEPT-BY-WORDS.yaml'), 'utf8'));
  const scene = pack.scenarios.find((item: { id: string }) => item.id === 'PAVILION-CONCEPT-BY-WORDS');
  expect(scenePackagesField(scene?.packages)).toEqual(['apps/desktop']);
});
