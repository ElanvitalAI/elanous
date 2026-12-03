// ACP-POOL-STOP-GRACE-POLICY — the pooled ACP child's SIGTERM → SIGKILL grace comes from graphs/policies/acp-pool.yaml.
// Expectations are literals, not product constants.
import { expect, test } from 'bun:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { acpPoolStopGraceMs, defaultPoolPolicy } from '../src/llm/acp-llm/pool';

const scratch = (body: string): string => {
  const path = join(mkdtempSync(join(tmpdir(), 'acp-pool-policy-')), 'acp-pool.yaml');
  writeFileSync(path, body);
  return path;
};

test('the shipped policy says 3000 ms and the default pool policy carries it', () => {
  expect(acpPoolStopGraceMs()).toBe(3000);
  expect(defaultPoolPolicy(16 * 1024 ** 3).stopGraceMs).toBe(3000);
});

test('a tuned value in the policy file is what the pool reads', () => {
  expect(acpPoolStopGraceMs(scratch('version: 1\nstop_grace_ms: 7500\n'))).toBe(7500);
});

test('missing file, missing key or a non-positive value → the 3000 ms fallback', () => {
  expect(acpPoolStopGraceMs(join(tmpdir(), 'no-such-dir-acp-pool', 'acp-pool.yaml'))).toBe(3000);
  expect(acpPoolStopGraceMs(scratch('version: 1\n'))).toBe(3000);
  expect(acpPoolStopGraceMs(scratch('version: 1\nstop_grace_ms: 0\n'))).toBe(3000);
  expect(acpPoolStopGraceMs(scratch('version: 1\nstop_grace_ms: soon\n'))).toBe(3000);
});
