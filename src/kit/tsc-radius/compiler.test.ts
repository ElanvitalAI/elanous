// TSC-RADIUS judge choice — SIM: version bump · not installed · crash. Expectations are independent literals.
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { compilerCrashed, normalizeDiagnostics, parseTscRadiusPolicy, pickCompiler } from './index.js';
import { dirname, join } from 'node:path';
import { loadTscRadiusPolicy, TSC_RADIUS_POLICY_PATH } from './live.js';

const yaml = readFileSync(TSC_RADIUS_POLICY_PATH, 'utf8');
const policy = loadTscRadiusPolicy(TSC_RADIUS_POLICY_PATH);

test('the shipped pin and package.json agree (a version bump edits both)', () => {
  const pkg = JSON.parse(readFileSync(new URL('../../../package.json', import.meta.url), 'utf8')) as { devDependencies: Record<string, string> };
  expect(policy.compiler.tsgoVersion).toBe('7.0.0-dev.20260707.2');
  expect(pkg.devDependencies['@typescript/native-preview']).toBe('7.0.0-dev.20260707.2');
});

test('judge: pinned tsgo installed → tsgo · bumped install without the YAML line → tsc (recorded) · not installed → tsc', () => {
  expect(pickCompiler('7.0.0-dev.20260707.2', policy.compiler)).toEqual({ name: 'tsgo', version: '7.0.0-dev.20260707.2' });
  expect(pickCompiler('7.0.0-dev.20260801.1', policy.compiler)).toEqual({ name: 'tsc', fallback: 'tsgo-version 7.0.0-dev.20260801.1 ≠ pinned 7.0.0-dev.20260707.2' });
  expect(pickCompiler(null, policy.compiler)).toEqual({ name: 'tsc', fallback: 'tsgo-not-installed' });
  expect(() => parseTscRadiusPolicy(yaml, file => readFileSync(join(dirname(TSC_RADIUS_POLICY_PATH), file), 'utf8').replace('tsgo_version: 7.0.0-dev.20260707.2', "tsgo_version: '^7.0.0'"))).toThrow('invalid compiler.tsgo_version (exact version, no range)');
});

test('a run without a verdict = crash (retry with tsc) · diagnostics or exit 0 = verdict', () => {
  expect(compilerCrashed(null, '')).toBe(true);
  expect(compilerCrashed(139, 'Segmentation fault')).toBe(true);
  expect(compilerCrashed(1, 'panic: runtime error: index out of range')).toBe(true);
  expect(compilerCrashed(2, "src/a.ts(1,1): error TS2322: Type 'x' is not assignable.")).toBe(false);
  expect(compilerCrashed(0, '')).toBe(false);
});

test('a diagnostic naming the tree\'s absolute path is the same key in head and base worktrees (12-04 e2e #42373)', () => {
  const head = normalizeDiagnostics('src/d/b.ts(96,23): error TS4058: Return type uses name \'J\' from external module "/w/head-wt/src/llm/j" but cannot be named.\n', ['/w/head-wt']);
  const base = normalizeDiagnostics('src/d/b.ts(90,23): error TS4058: Return type uses name \'J\' from external module "/w/base-wt-1/src/llm/j" but cannot be named.\n', ['/w/base-wt-1/']);
  expect(head).toEqual(['src/d/b.ts: error TS4058: Return type uses name \'J\' from external module "src/llm/j" but cannot be named.']);
  expect(base).toEqual(head);
});
