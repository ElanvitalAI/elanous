import { expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parse } from 'yaml';
import { loadTscRadiusPolicy, TSC_RADIUS_POLICY_PATH } from './live.js';

interface SplitPolicyManifest {
  slots: string;
  compiler: string;
  dts: string;
}

test('the shipped radius policy loads its three independently editable sections', () => {
  const manifest = parse(readFileSync(TSC_RADIUS_POLICY_PATH, 'utf8')) as SplitPolicyManifest;
  expect([manifest.slots, manifest.compiler, manifest.dts]).toEqual([
    'tsc-radius-slots.yaml', 'tsc-radius-compiler.yaml', 'tsc-radius-dts.yaml',
  ]);
  for (const file of [manifest.slots, manifest.compiler, manifest.dts]) {
    expect(existsSync(join(dirname(TSC_RADIUS_POLICY_PATH), file))).toBe(true);
  }
  const policy = loadTscRadiusPolicy(TSC_RADIUS_POLICY_PATH);
  expect(policy.slots.gb['land-full']).toBe(9);
  expect(policy.compiler.tsgoPackage).toBe('@typescript/native-preview');
  expect(policy.dts.maxReuseCommits).toBe(40);
});
