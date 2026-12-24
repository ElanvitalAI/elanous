import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseGraphTemplateYaml } from '../../self-implement/graph-yaml.js';
import { lintUnionSpec, parseUnionSpec } from './schema.js';
test('every graphs/unions YAML passes schema and semantic lint', () => {
  const root = resolve(import.meta.dir, '../../..');
  const files = [...new Bun.Glob('graphs/unions/**/*.yaml').scanSync({ cwd: root })];
  expect(files.length).toBeGreaterThan(0); // 출처: 내부 문서 `UNION-SPEC` §7 — prevent vacuous scans.
  for (const file of files) {
    if (file.endsWith('/recipes.yaml')) continue;
    if (file.startsWith('graphs/unions/templates/weave/')) {
      expect(parseGraphTemplateYaml(readFileSync(resolve(root, file), 'utf8'), file).errors).toEqual([]);
      continue;
    }
    const parsed = parseUnionSpec(readFileSync(resolve(root, file), 'utf8'));
    expect(Array.isArray(parsed), `${file}: ${JSON.stringify(parsed)}`).toBe(false);
    if (!Array.isArray(parsed)) expect(lintUnionSpec(parsed), file).toEqual([]);
  }
});
