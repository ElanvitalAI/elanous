import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SPAWN_SYNC_MAX_BUFFER } from '../src/util/spawn-sync-output.js';
import { exportImportCheck, importsToCompare, runPublicExportImportGate } from './ci-public-export-import-gate.js';
import { loadExportConfig, selectExportFiles } from './public-export.js';

/** A tiny tracked repo whose public manifest includes src/** and excludes the directive index. */
function fixture(): string {
  const root = mkdtempSync(join(tmpdir(), 'export-import-gate-'));
  // public-export.ts imports typescript at load. The selectors this gate calls do not use it.
  mkdirSync(join(root, 'node_modules/typescript'), { recursive: true });
  writeFileSync(join(root, 'node_modules/typescript/package.json'), '{"name":"typescript","version":"0.0.0","main":"index.js"}\n');
  writeFileSync(join(root, 'node_modules/typescript/index.js'), 'module.exports = {};\n');
  mkdirSync(join(root, 'src/decisions'), { recursive: true });
  mkdirSync(join(root, 'src/directives'), { recursive: true });
  mkdirSync(join(root, 'release'), { recursive: true });
  writeFileSync(join(root, 'release/public-export.yaml'), [
    'include:',
    '  - src/**',
    'exclude:',
    '  - src/directives/directive-index*',
    '',
  ].join('\n'));
  writeFileSync(join(root, 'src/directives/directive-index.ts'), 'export const index = 1;\n');
  writeFileSync(join(root, 'src/directives/kept.ts'), 'export const kept = 1;\n');
  writeFileSync(join(root, 'src/decisions/proact-meter.ts'), "import { index } from '../directives/directive-index.js';\nexport const meter = index;\n");
  const git = spawnSync('git', ['init', '-q'], { cwd: root });
  expect(git.status).toBe(0);
  const add = spawnSync('git', ['add', '-A'], { cwd: root, env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } });
  expect(add.status).toBe(0);
  return root;
}

test('private checking dependencies remove scenes and companions transitively, but preserve product and explicit paths', async () => {
  const root = fixture();
  try {
    const files: Record<string, string> = {
      'apps/desktop/private.ts': 'export const value = 1;',
      'src/ux-sim/sim-world/desktop/private.ts': "export const load = () => import('../../../../apps/desktop/private');",
      'src/ux-sim/sim-world/desktop/chain.ts': "import './private';",
      'src/ux-sim/sim-world/desktop/public.ts': 'export const value = 1;',
      'src/ux-sim/sim-world/desktop/public.sim.test.ts': "import '../../../../apps/desktop/private';",
      'src/ux-sim/worlds/packs/desktop/public.yaml': 'name: public',
      'src/ux-sim/sim-world/desktop/explicit.test.ts': "import '../../../../apps/desktop/private';",
      'src/ux-sim/worlds/packs/desktop/private.yaml': 'name: private',
      'src/ux-sim/worlds/expect/desktop/private.json': '{}',
      'src/ux-sim/worlds/packs/desktop/chain.yaml': 'name: chain',
      'src/ux-sim/worlds/expect/desktop/chain.json': '{}',
      'apps/pwa/src/test-devices/private-device.ts': "import '../../../../src/ux-sim/sim-world/desktop/private';",
      'apps/pwa/src/test-devices/public-device.ts': 'export const ok = 1;',
      'src/ux-sim/sim-world/desktop/uses-device.ts': "import '../../../../apps/pwa/src/test-devices/private-device';",
      'src/decisions/product.ts': "import '../../apps/desktop/private';",
    };
    for (const [file, content] of Object.entries(files)) {
      mkdirSync(join(root, file, '..'), { recursive: true });
      writeFileSync(join(root, file), content);
    }
    writeFileSync(join(root, 'release/public-export.yaml'), 'include: [src/**, apps/pwa/**, src/ux-sim/sim-world/desktop/explicit.test.ts]\nexclude: []\n');
    expect(spawnSync('git', ['add', '-A'], { cwd: root }).status).toBe(0);
    const tracked = String(spawnSync('git', ['ls-files', '-z'], { maxBuffer: SPAWN_SYNC_MAX_BUFFER, cwd: root }).stdout).split('\0').filter(Boolean);
    const selected = selectExportFiles(tracked, loadExportConfig(root), root);
    for (const file of Object.keys(files).filter((f) => /\/(private|chain|private-device|uses-device)\.(?:ts|yaml|json)$/.test(f))) expect(selected).not.toContain(file);
    expect(selected).toContain('src/ux-sim/sim-world/desktop/public.ts');
    expect(selected).toContain('src/ux-sim/worlds/packs/desktop/public.yaml');
    expect(selected).toContain('apps/pwa/src/test-devices/public-device.ts');
    expect(selected).not.toContain('src/ux-sim/sim-world/desktop/public.sim.test.ts');
    expect(selected).toContain('src/ux-sim/sim-world/desktop/explicit.test.ts');
    const gate = (file: string) => runPublicExportImportGate({ args: ['--changed-files', file], cwd: root, log: () => {}, error: () => {} });
    expect(await gate('src/ux-sim/sim-world/desktop/private.ts')).toBe(0);
    expect(await gate('src/ux-sim/sim-world/desktop/chain.ts')).toBe(0);
    expect(await gate('apps/pwa/src/test-devices/private-device.ts')).toBe(0);
    expect(await gate('src/ux-sim/sim-world/desktop/uses-device.ts')).toBe(0);
    expect(await runPublicExportImportGate({ args: ['--pre-cut'], cwd: root, log: () => {}, error: () => {} })).toBe(0);
    expect(await gate('src/decisions/product.ts')).toBe(1);
    expect(await gate('src/ux-sim/sim-world/desktop/explicit.test.ts')).toBe(1);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('an included file that statically imports an excluded module fails and names path:line → target', async () => {
  const root = fixture();
  try {
    const result = await exportImportCheck(['src/decisions/proact-meter.ts'], root);
    expect(result.measured).toBe(true);
    expect(result.hits).toEqual([{ file: 'src/decisions/proact-meter.ts', line: 1, target: 'src/directives/directive-index.ts' }]);
    const errors: string[] = [];
    const code = await runPublicExportImportGate({
      args: ['--changed-files', 'src/decisions/proact-meter.ts'],
      cwd: root,
      log: () => {},
      error: (line) => errors.push(line),
    });
    expect(code).toBe(1);
    expect(errors.join('\n')).toContain('src/decisions/proact-meter.ts:1 → src/directives/directive-index.ts');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('removing that import passes, and importing a module that is not excluded passes', async () => {
  const root = fixture();
  try {
    writeFileSync(join(root, 'src/decisions/proact-meter.ts'), 'export const meter = 1;\n');
    expect(await exportImportCheck(['src/decisions/proact-meter.ts'], root)).toMatchObject({ measured: true, hits: [] });
    expect(await runPublicExportImportGate({ args: ['--changed-files', 'src/decisions/proact-meter.ts'], cwd: root, log: () => {}, error: () => {} })).toBe(0);

    writeFileSync(join(root, 'src/decisions/proact-meter.ts'), "import { kept } from '../directives/kept.js';\nexport const meter = kept;\n");
    const kept = await exportImportCheck(['src/decisions/proact-meter.ts'], root);
    expect(kept.hits).toEqual([]);
    expect(await runPublicExportImportGate({ args: ['--changed-files', 'src/decisions/proact-meter.ts'], cwd: root, log: () => {}, error: () => {} })).toBe(0);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a non-literal specifier is counted as unseen and does not fail the gate by itself', async () => {
  const root = fixture();
  try {
    writeFileSync(join(root, 'src/decisions/proact-meter.ts'), "import { createRequire } from 'node:module';\nconst require = createRequire(import.meta.url);\nconst name = 'directive-index';\nrequire('../directives/' + name);\nexport const meter = 1;\n");
    const logs: string[] = [];
    const result = await exportImportCheck(['src/decisions/proact-meter.ts'], root);
    expect(result.hits).toEqual([]);
    expect(result.unseen).toBeGreaterThan(0);
    expect(await runPublicExportImportGate({
      args: ['--changed-files', 'src/decisions/proact-meter.ts'],
      cwd: root,
      log: (line) => logs.push(line),
      error: () => {},
    })).toBe(0);
    expect(logs.join('\n')).toContain('못 봄');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('export from and a dynamic import() of an excluded module are hits; an excluded importer is not scanned', async () => {
  const root = fixture();
  try {
    writeFileSync(join(root, 'src/decisions/proact-meter.ts'), "export { index } from '../directives/directive-index';\nexport const load = () => import('../directives/directive-index.ts');\n");
    const result = await exportImportCheck(['src/decisions/proact-meter.ts'], root);
    expect(result.hits.map((hit) => `${hit.file}:${hit.line} → ${hit.target}`)).toEqual([
      'src/decisions/proact-meter.ts:1 → src/directives/directive-index.ts',
      'src/decisions/proact-meter.ts:2 → src/directives/directive-index.ts',
    ]);
    expect((await exportImportCheck(['src/directives/directive-index.ts'], root)).hits).toEqual([]);
    expect(await runPublicExportImportGate({ args: ['--changed-files'], cwd: root, log: () => {}, error: () => {} })).toBe(0);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('an excluded module that the export replaces is present in the export, so importing it is not a hit', async () => {
  const root = fixture();
  try {
    // Same shape as apps/pwa/.../sidebar-nav-private.ts: excluded from the private tree, written by `replace`.
    writeFileSync(join(root, 'release/public-export.yaml'), [
      'include:',
      '  - src/**',
      'exclude:',
      '  - src/directives/directive-index*',
      'replace:',
      '  src/directives/directive-index.ts: release/public/directive-index.ts',
      '',
    ].join('\n'));
    expect(await exportImportCheck(['src/decisions/proact-meter.ts'], root)).toMatchObject({ measured: true, hits: [] });
    expect(await runPublicExportImportGate({ args: ['--changed-files', 'src/decisions/proact-meter.ts'], cwd: root, log: () => {}, error: () => {} })).toBe(0);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a replaced private original is not scanned as an importer, even if it imports an excluded module', async () => {
  const root = fixture();
  try {
    writeFileSync(join(root, 'release/public-export.yaml'), [
      'include:',
      '  - src/**',
      'exclude:',
      '  - src/directives/directive-index*',
      '  - src/decisions/proact-meter.ts',
      'replace:',
      '  src/decisions/proact-meter.ts: release/public/proact-meter.ts',
      '',
    ].join('\n'));
    // proact-meter.ts (excluded, replaced) still imports the excluded directive index — the export ships the replacement.
    expect(await exportImportCheck(['src/decisions/proact-meter.ts'], root)).toMatchObject({ measured: true, hits: [] });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('pre-cut rejects a committed PWA import of an excluded file and a JS specifier for a shipped TS file', async () => {
  const root = fixture();
  try {
    mkdirSync(join(root, 'apps/pwa/src'), { recursive: true });
    writeFileSync(join(root, 'release/public-export.yaml'), [
      'include: [src/**, apps/pwa/**]',
      'exclude: [src/directives/directive-index*]',
    ].join('\n'));
    writeFileSync(join(root, 'apps/pwa/src/page.tsx'), [
      "import {",
      "  index,",
      "} from '../../../src/directives/directive-index';",
      "export { kept } from '../../../src/directives/kept.js';",
    ].join('\n'));
    expect(spawnSync('git', ['add', '-A'], { cwd: root }).status).toBe(0);
    expect(spawnSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'fixture'], { cwd: root }).status).toBe(0);
    const errors: string[] = [];
    expect(await runPublicExportImportGate({
      args: ['--pre-cut'], cwd: root, log: () => {}, error: (line) => errors.push(line),
    })).toBe(1);
    expect(errors.join('\n')).toContain("apps/pwa/src/page.tsx:3");
    expect(errors.join('\n')).toContain("../../../src/directives/directive-index");
    expect(errors.join('\n')).toContain("apps/pwa/src/page.tsx:4");
    expect(errors.join('\n')).toContain("../../../src/directives/kept.js");
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('LAND-REPAIR-43371 — pre-cut scans the replacement source written at a public PWA path', async () => {
  const root = fixture();
  try {
    mkdirSync(join(root, 'apps/pwa/src'), { recursive: true });
    mkdirSync(join(root, 'release/public'), { recursive: true });
    writeFileSync(join(root, 'release/public-export.yaml'), [
      'include: [src/**, apps/pwa/**]',
      'exclude: [src/directives/directive-index*, apps/pwa/src/private-page.tsx]',
      'replace:',
      '  apps/pwa/src/private-page.tsx: release/public/page.tsx',
    ].join('\n'));
    writeFileSync(join(root, 'apps/pwa/src/private-page.tsx'), "export const page = 1;\n");
    // the replacement (shipped at apps/pwa/src/private-page.tsx) imports an excluded module, resolved at the public path
    writeFileSync(join(root, 'release/public/page.tsx'), "import { index } from '../../../src/directives/directive-index';\nexport const page = index;\n");
    expect(spawnSync('git', ['add', '-A'], { cwd: root }).status).toBe(0);
    expect(spawnSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'fixture'], { cwd: root }).status).toBe(0);
    const errors: string[] = [];
    expect(await runPublicExportImportGate({ args: ['--pre-cut'], cwd: root, log: () => {}, error: (line) => errors.push(line) })).toBe(1);
    expect(errors.join('\n')).toContain('apps/pwa/src/private-page.tsx:1');
    expect(errors.join('\n')).toContain('[replace release/public/page.tsx]');
    expect(errors.join('\n')).toContain('src/directives/directive-index.ts (excluded from public export)');
    // a clean replacement passes
    writeFileSync(join(root, 'release/public/page.tsx'), "export const page = 1;\n");
    expect(spawnSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qam', 'clean'], { cwd: root }).status).toBe(0);
    expect(await runPublicExportImportGate({ args: ['--pre-cut'], cwd: root, log: () => {}, error: () => {} })).toBe(0);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

/** A repo with one commit whose public file already names a private module, then `change` as the second commit. */
async function since(change: (root: string) => void): Promise<{ code: number; errors: string }> {
  const root = fixture();
  const env = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
  const git = (...args: string[]) => { const run = spawnSync('git', args, { cwd: root, env, encoding: 'utf8' }); expect(run.status).toBe(0); return run.stdout.trim(); };
  try {
    writeFileSync(join(root, '.gitignore'), 'node_modules\n');
    mkdirSync(join(root, 'src/hidden'), { recursive: true });
    writeFileSync(join(root, 'src/hidden/old.ts'), "import { index } from '../directives/directive-index.js';\nexport const old = index;\n");
    writeFileSync(join(root, 'release/public-export.yaml'), 'include:\n  - src/**\nexclude:\n  - src/directives/directive-index*\n  - src/hidden/**\n');
    git('rm', '-rq', '--cached', 'node_modules'); git('add', '-A'); git('commit', '-qm', 'base');
    const base = git('rev-parse', 'HEAD');
    change(root); git('add', '-A'); git('commit', '-qm', 'change');
    const errors: string[] = [];
    const code = await runPublicExportImportGate({ args: ['--new-since', base], cwd: root, log: () => {}, error: (line) => errors.push(line) });
    return { code, errors: errors.join('\n') };
  } finally { rmSync(root, { recursive: true, force: true }); }
}

test('new since the base: touching a file that already names a private module is no fault', async () => {
  const got = await since(root => writeFileSync(join(root, 'src/decisions/proact-meter.ts'), "import { index } from '../directives/directive-index.js';\nexport const meter = index + 1;\n"));
  expect(got).toEqual({ code: 0, errors: '' });
});

test('new since the base: an added import of a private module is a fault', async () => {
  const got = await since(root => writeFileSync(join(root, 'src/decisions/other.ts'), "import { index } from '../directives/directive-index.js';\nexport const other = index;\n"));
  expect(got.code).toBe(1);
  expect(got.errors).toContain('src/decisions/other.ts → src/directives/directive-index.ts');
});

test('new since the base: a file with an old private import that joins the public list is a fault', async () => {
  const got = await since(root => {
    const list = join(root, 'release/public-export.yaml');
    writeFileSync(list, readFileSync(list, 'utf8').replace('  - src/hidden/**\n', ''));   // only the list changes
  });
  expect(got.code).toBe(1);
  expect(got.errors).toContain('src/hidden/old.ts → src/directives/directive-index.ts');
});

test('new since the base: an old import in untouched files is not compared, and every way to a new one still is', async () => {
  const root = fixture(), pair = 'src/decisions/proact-meter.ts → src/directives/directive-index.ts';
  try {
    writeFileSync(join(root, 'release/public-export.yaml'), 'include:\n  - src/**\nexclude:\n  - src/directives/directive-index*\n');
    const compared = (...touched: string[]) => importsToCompare(root, [pair], new Set(touched));
    expect(await compared('src/other.ts', 'docs/a.md')).toEqual([]);
    for (const touched of ['src/decisions/proact-meter.ts', 'src/directives/directive-index.ts', 'src/directives/directive-index/index.ts', 'src/directives/directive-index.tsx',
      'release/public-export.yaml', 'scripts/public-export.ts']) expect([touched, await compared(touched)]).toEqual([touched, [pair]]);
    const byImports = 'src/a.fixture.ts → src/directives/directive-index.ts', listed = 'src/a.ts → src/b.ts';
    expect(await importsToCompare(root, [byImports, listed], new Set(['src/other.ts']))).toEqual([byImports, listed]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('new since the base: falls back to git archive when git worktree add cannot write .git/worktrees', async () => {
  const runCase = async (mutate: (root: string) => void) => since((root) => {
    // Block git worktree creation so newExportImports exercises the archive fallback.
    writeFileSync(join(root, '.git/worktrees'), 'blocked');
    mutate(root);
  });
  const touched = await runCase((root) => {
    writeFileSync(join(root, 'src/decisions/proact-meter.ts'), "import { index } from '../directives/directive-index.js';\nexport const meter = index + 2;\n");
  });
  expect(touched).toEqual({ code: 0, errors: '' });

  const added = await runCase((root) => {
    writeFileSync(join(root, 'src/decisions/other.ts'), "import { index } from '../directives/directive-index.js';\nexport const other = index;\n");
  });
  expect(added.code).toBe(1);
  expect(added.errors).toContain('src/decisions/other.ts → src/directives/directive-index.ts');
});
