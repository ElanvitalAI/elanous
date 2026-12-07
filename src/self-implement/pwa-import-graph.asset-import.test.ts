import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { reverseImportAffectedRoots } from './pwa-import-graph.js';

function fixture(files: Record<string, string>, run: (dir: string) => void): void {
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
  fixture({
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

test('missing .md without a TS candidate is a leaf', () => {
  fixture({
    'src/root.ts': "import './module.ts';",
    'src/module.ts': "import './asset.md'; export const value = 1;",
  }, (dir) => {
    const result = reverseImportAffectedRoots(dir, new Set(['src/module.ts']), {
      listFiles: () => ['src/root.ts', 'src/module.ts'],
      readFile: (path) => readFileSync(path, 'utf8'),
    });
    expect(result.failure).toBeUndefined();
    expect([...(result.roots ?? [])].sort()).toEqual(['src/module.ts', 'src/root.ts']);
  });
});

for (const ext of ['yaml', 'yml', 'json', 'md', 'txt', 'css', 'svg', 'png', 'html', 'jsonl', 'tsv', 'csv']) {
  for (const kind of ['import', 'require'] as const) {
    for (const exists of [false, true]) {
      test(`${kind} of ${exists ? 'existing' : 'missing'} .${ext} is a leaf, even with a TS candidate`, () => {
        const statement = kind === 'import' ? `import './asset.${ext}';` : `require('./asset.${ext}');`;
        fixture({
          'src/root.ts': "import './module.ts';",
          'src/module.ts': `${statement} export const value = 1;`,
          [`src/asset.${ext}.ts`]: 'export {};',
          ...(exists ? { [`src/asset.${ext}`]: 'asset' } : {}),
        }, (dir) => {
          const options = {
            listFiles: () => ['src/root.ts', 'src/module.ts', `src/asset.${ext}.ts`],
            readFile: (path: string) => readFileSync(path, 'utf8'),
          };
          const result = reverseImportAffectedRoots(dir, new Set(['src/module.ts']), options);
          expect(result.failure).toBeUndefined();
          expect([...(result.roots ?? [])].sort()).toEqual(['src/module.ts', 'src/root.ts']);
          const candidate = reverseImportAffectedRoots(dir, new Set([`src/asset.${ext}.ts`]), options);
          expect(candidate.failure).toBeUndefined();
          expect([...(candidate.roots ?? [])]).toEqual([`src/asset.${ext}.ts`]);
        });
      });
    }
  }
}

for (const ext of ['ts', 'tsx', 'js', 'unlisted']) {
  for (const kind of ['import', 'require'] as const) {
    test(`missing .${ext} ${kind} fails closed`, () => {
      const statement = kind === 'import' ? `import './z.${ext}';` : `require('./z.${ext}');`;
      fixture({ 'src/root.ts': `${statement} export {};` }, (dir) => {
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
