import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { moduleRelativePolicies } from './module-relative-policy.js';
import baseline from './module-relative-policy.allowlist.json';

// Allowlisted production readers need per-organ relocated integration proofs; migrating all in this P0 exceeds its 400-line scope.
// Each entry pins the exact expression (no file-wide exemption). Remove it when that organ migrates to the runtime resolver.
// Source-tree tests and sim fixtures intentionally read source assets and are not installed runtime readers.
export function offenders() {
  const root = resolve(import.meta.dir, '../..');
  return [...new Bun.Glob('src/**/*.{ts,tsx}').scanSync({ cwd: root })].sort().flatMap(file => {
    if (/\.(test|spec)\./.test(file) || file.includes('/ux-sim/')) return [];
    return moduleRelativePolicies(readFileSync(resolve(root, file), 'utf8')).map(expression => `${file}: ${expression}`);
  });
}
test('no new module-relative graphs/policies paths in installed source', () => {
  const current = offenders();
  expect(current.filter(row => !baseline.entries.includes(row))).toEqual([]);
  expect(baseline.entries.filter(row => !current.includes(row))).toEqual([]);
  expect(baseline.reason.length).toBeGreaterThan(0);
}, 60_000);
test('ratchet detects direct reads, split paths and aliased roots; accepts the shared resolver', () => {
  for (const text of [
    "readFileSync(join(import.meta.dir, '../../graphs/policies/heal-loop.yaml'))",
    "const ROOT = resolve(import.meta.dir, '../..'); readFileSync(join(ROOT, 'graphs', 'policies', 'a.yaml'))",
    "readFileSync(new URL('../../graphs/policies/a.yaml', import.meta.url))",
    "readFileSync(join(import.meta.dir, '../../graphs/polic\\u0069es/a.yaml'))",
  ]) expect(moduleRelativePolicies(text).length).toBeGreaterThan(0);
  expect(moduleRelativePolicies("readFileSync(join(policiesDir(), 'heal-loop.yaml'))")).toEqual([]);
  expect(moduleRelativePolicies("const answer = 42;")).toEqual([]);
});

test('ratchet fast path keeps non-module policy text out of the parser', () => {
  expect(moduleRelativePolicies("const note = 'graphs/policies/example.yaml';")).toEqual([]);
  expect(moduleRelativePolicies("const note = 'import.meta and graphs only';")).toEqual([]);
});
