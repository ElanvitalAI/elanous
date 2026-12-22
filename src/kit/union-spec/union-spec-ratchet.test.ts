import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { lintUnionSpec, parseUnionSpec } from './schema.js';
test('every graphs/unions YAML passes schema and semantic lint', () => {
  const root = resolve(import.meta.dir, '../../..');
  const files = [...new Bun.Glob('graphs/unions/**/*.yaml').scanSync({ cwd: root })];
  expect(files.length).toBeGreaterThan(0); // 출처: 내부 문서 `UNION-SPEC` §7 — prevent vacuous scans.
  for (const file of files) {
    const parsed = parseUnionSpec(readFileSync(resolve(root, file), 'utf8'));
    expect(Array.isArray(parsed), `${file}: ${JSON.stringify(parsed)}`).toBe(false);
    if (!Array.isArray(parsed)) expect(lintUnionSpec(parsed), file).toEqual([]);
  }
});
