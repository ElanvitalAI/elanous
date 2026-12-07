import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { writeScopedTypecheckConfig } from './scoped-typecheck-config.js';
import { reverseImportAffectedRoots } from './pwa-import-graph.js';

function fixture(): string {
  // realpath: macOS tmpdir is a symlink (/var → /private/var) and the config path comes back resolved.
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'scoped-typecheck-config-')));
  mkdirSync(join(cwd, 'src'), { recursive: true });
  writeFileSync(join(cwd, 'tsconfig.json'), JSON.stringify({
    compilerOptions: { strict: true, noEmit: true, target: 'ES2022', types: [] },
    include: ['src/**/*.ts'],
  }));
  writeFileSync(join(cwd, 'src', 'changed.ts'), 'export const changed: number = 1;\n');
  writeFileSync(join(cwd, 'src', 'unrelated.ts'), 'export const unrelated: number = "broken";\n');
  return cwd;
}

describe('writeScopedTypecheckConfig', () => {
  test('only existing regular files are included, deduplicated and relative to the config directory', () => {
    const cwd = fixture();
    mkdirSync(join(cwd, 'apps/pwa/src'), { recursive: true });
    writeFileSync(join(cwd, 'apps/pwa/tsconfig.json'), JSON.stringify({ extends: '../../tsconfig.json' }));
    writeFileSync(join(cwd, 'apps/pwa/src/view.tsx'), 'export const view = 1;\n');
    try {
      const scoped = writeScopedTypecheckConfig(cwd, 'apps/pwa/tsconfig.json', [
        'apps/pwa/src/view.tsx', 'apps/pwa/src/view.tsx', './src/changed.ts',
        'apps/pwa/src/deleted.tsx', 'apps/pwa/src', '../outside.ts',
      ]);
      expect(scoped).not.toBeNull();
      try {
        const config = JSON.parse(readFileSync(scoped!.config, 'utf8'));
        expect(dirname(scoped!.config)).toBe(join(cwd, 'apps/pwa'));
        expect(config).toEqual({
          extends: join(cwd, 'apps/pwa/tsconfig.json'),
          files: ['src/view.tsx', '../../src/changed.ts'],
          include: [], exclude: [],
        });
      } finally {
        scoped!.cleanup();
      }
      expect(existsSync(scoped!.config)).toBe(false);
      expect(existsSync(join(cwd, 'apps/pwa/tsconfig.json'))).toBe(true);
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  test('ambient declarations from the inherited project survive scoped roots without importing them', () => {
    const cwd = fixture();
    try {
      writeFileSync(join(cwd, 'src/globals.d.ts'), 'declare const PROJECT_GLOBAL: number;\n');
      writeFileSync(join(cwd, 'src/changed.ts'), 'export const changed: number = PROJECT_GLOBAL;\n');
      const scoped = writeScopedTypecheckConfig(cwd, 'tsconfig.json', ['src/changed.ts']);
      expect(scoped).not.toBeNull();
      try {
        const config = JSON.parse(readFileSync(scoped!.config, 'utf8')) as { files: string[] };
        expect(config.files).toEqual(['src/changed.ts', 'src/globals.d.ts']);
        const checked = spawnSync('bunx', ['tsc', '--noEmit', '-p', scoped!.config], { cwd, encoding: 'utf8', timeout: 30_000 });
        expect(checked.status).toBe(0);
        expect(checked.stdout).not.toContain('TS2304');
      } finally {
        scoped!.cleanup();
      }
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  }, 90_000);

  test('missing or deleted inputs produce null without creating a config', () => {
    const cwd = fixture();
    try {
      const before = readdirSync(cwd).sort();
      expect(writeScopedTypecheckConfig(cwd, 'tsconfig.json', [])).toBeNull();
      expect(writeScopedTypecheckConfig(cwd, 'tsconfig.json', ['src/gone.ts', 'src'])).toBeNull();
      expect(readdirSync(cwd).sort()).toEqual(before);
      expect(readFileSync(join(cwd, 'tsconfig.json'), 'utf8')).toContain('src/**/*.ts');
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  test('tsc uses only the scoped roots while retaining inherited compiler options and cleanup removes the generated config', () => {
    const cwd = fixture();
    try {
      const scoped = writeScopedTypecheckConfig(cwd, 'tsconfig.json', ['src/changed.ts']);
      expect(scoped).not.toBeNull();
      try {
        const result = spawnSync('bunx', ['tsc', '--noEmit', '-p', scoped!.config, '--listFilesOnly'], {
          cwd, encoding: 'utf8', timeout: 30_000,
        });
        expect(result.status).toBe(0);
        expect(result.stdout).toContain(join(cwd, 'src/changed.ts'));
        expect(result.stdout).not.toContain(join(cwd, 'src/unrelated.ts'));
        const clean = spawnSync('bunx', ['tsc', '--noEmit', '-p', scoped!.config], { cwd, encoding: 'utf8', timeout: 30_000 });
        expect(clean.status).toBe(0);
        writeFileSync(join(cwd, 'src/changed.ts'), 'export const changed: number = "broken";\n');
        const broken = spawnSync('bunx', ['tsc', '--noEmit', '-p', scoped!.config], { cwd, encoding: 'utf8', timeout: 30_000 });
        expect(broken.status).not.toBe(0);
        expect(broken.stdout).toContain('src/changed.ts');
        expect(broken.stdout).not.toContain('src/unrelated.ts');
      } finally {
        scoped!.cleanup();
      }
      expect(existsSync(scoped!.config)).toBe(false);
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  }, 90_000);
});

function assetGraphFixture(files: Record<string, string>, run: (dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), 'asset-graph-'));
  try {
    for (const [file, content] of Object.entries(files)) {
      mkdirSync(join(dir, file, '..'), { recursive: true });
      writeFileSync(join(dir, file), content);
    }
    run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('reverseImportAffectedRoots computes TS roots when a dependency imports ./x.facts.yaml and ./y.json', () => {
  assetGraphFixture({
    'src/root.ts': "import { value } from './module.ts'; export { value };",
    'src/module.ts': "import './x.facts.yaml'; import data from './y.json'; export const value = data;",
    'src/y.json': '{}',
    'src/y.json.ts': 'export {};',
  }, (dir) => {
    const result = reverseImportAffectedRoots(dir, new Set(['src/module.ts']), {
      listFiles: () => ['src/root.ts', 'src/module.ts', 'src/y.json.ts'],
      readFile: (path) => readFileSync(path, 'utf8'),
    });
    expect(result.failure).toBeUndefined();
    expect([...(result.roots ?? [])].sort()).toEqual(['src/module.ts', 'src/root.ts']);
    const asset = reverseImportAffectedRoots(dir, new Set(['src/y.json.ts']), {
      listFiles: () => ['src/root.ts', 'src/module.ts', 'src/y.json.ts'],
      readFile: (path) => readFileSync(path, 'utf8'),
    });
    expect(asset.failure).toBeUndefined();
    expect([...(asset.roots ?? [])]).toEqual(['src/y.json.ts']);
  });
});

for (const ext of ['yaml', 'yml', 'json', 'md', 'txt', 'css', 'svg', 'png', 'html', 'jsonl', 'tsv', 'csv']) {
  for (const kind of ['import', 'require'] as const) {
    for (const exists of [false, true]) {
      test(`${kind} of ${exists ? 'existing' : 'missing'} .${ext} is a leaf`, () => {
        const statement = kind === 'import' ? `import './asset.${ext}';` : `require('./asset.${ext}');`;
        const candidate = `src/asset.${ext}.ts`;
        assetGraphFixture({
          'src/root.ts': "import './module.ts';",
          'src/module.ts': `${statement} export const value = 1;`,
          [candidate]: 'export {};',
          ...(exists ? { [`src/asset.${ext}`]: 'asset' } : {}),
        }, (dir) => {
          const options = {
            listFiles: () => ['src/root.ts', 'src/module.ts', candidate],
            readFile: (path: string) => readFileSync(path, 'utf8'),
          };
          const result = reverseImportAffectedRoots(dir, new Set(['src/module.ts']), options);
          expect(result.failure).toBeUndefined();
          expect([...(result.roots ?? [])].sort()).toEqual(['src/module.ts', 'src/root.ts']);
          const candidateResult = reverseImportAffectedRoots(dir, new Set([candidate]), options);
          expect(candidateResult.failure).toBeUndefined();
          expect([...(candidateResult.roots ?? [])]).toEqual([candidate]);
        });
      });
    }
  }
}

for (const ext of ['ts', 'tsx', 'js']) {
  for (const kind of ['import', 'require'] as const) {
    test(`missing .${ext} ${kind} fails closed`, () => {
      const statement = kind === 'import' ? `import './z.${ext}';` : `require('./z.${ext}');`;
      assetGraphFixture({ 'src/root.ts': `${statement} export {};` }, (dir) => {
        const result = reverseImportAffectedRoots(dir, new Set(['src/root.ts']), {
          listFiles: () => ['src/root.ts'],
          readFile: (path) => readFileSync(path, 'utf8'),
        });
        expect(result.failure).toBe(`src/root.ts 의 리터럴 import ./z.${ext} 해석 실패`);
        expect(result.roots).toBeUndefined();
      });
    });
  }
}
