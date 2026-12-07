import { expect, test } from 'bun:test';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { classifyLane, loadLanePolicy } from './index.js';

const policy = loadLanePolicy()!;
test('missing policy disables lanes', () => {
  expect(loadLanePolicy(join(tmpdir(), 'no-such-lane-policy.yaml'))).toBeNull();
});
test('blocked and security paths win over express selectors', () => {
  const docs = { kind: 'cell' as const, paths: ['docs/guide.md'] };
  expect(classifyLane(docs, policy).lane).toBe('express');
  expect(classifyLane({ ...docs, paths: ['docs/auth/guide.md'] }, policy).lane).toBe('heavy');
  expect(classifyLane({ ...docs, paths: ['docs/auth/guide.md'], draft: true }, policy).lane).toBe('blocked');
  expect(classifyLane({ ...docs, paths: [] }, policy).lane).toBe('standard');
  expect(classifyLane({ ...docs, paths: ['package.json'] }, policy).lane).toBe('heavy');
  expect(classifyLane({ ...docs, paths: ['src/ordinary.ts'], ownDeltaChars: 100,
    receipt: { sameDiff: true, green: true, proofExit0: true } }, policy).lane).toBe('express');
});
test('a heavy item at the split border stays heavy without a decision model', () => {
  const hub = { kind: 'pr' as const, paths: ['package.json'], carries: 5 };
  expect(classifyLane(hub, policy)).toMatchObject({ lane: 'heavy', by: 'fallback' });
  expect(classifyLane({ ...hub, paths: ['docs/auth/guide.md'] }, policy).lane).toBe('heavy');
});
