import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { HARNESS_CORE_KINDS, WORKFLOW_CORE_KINDS, getNodeKind, hasNodeKind, listNodeKinds, nodeKindAudience } from './registry.js';
import { isNodeKindRun } from './run-spec.js';
import type { NodeKindEntry } from './node-kind-types.js';

const registry = readFileSync(new URL('./registry.ts', import.meta.url), 'utf8');

test('HOT-FILE-SPLIT-REGISTRY-6EDB87: registry delegates vocabulary and run-spec checks', () => {
  expect(registry).toContain("from './core-kinds.js'");
  expect(registry).toContain("from './run-spec.js'");
  expect(registry).toContain("from './node-kind-types.js'");
  expect(registry).not.toContain('export const HARNESS_CORE_KINDS');
  expect(registry).not.toContain('function isNodeKindRun');
  expect(HARNESS_CORE_KINDS).toHaveLength(12);
  expect(WORKFLOW_CORE_KINDS).toHaveLength(24);
  expect(hasNodeKind('harness', 'decision')).toBe(true);
  expect(hasNodeKind('workflow', 'knowledge')).toBe(true);
  expect(listNodeKinds('workflow').some((entry) => entry.kind === 'kit:receipt')).toBe(true);
  const bad = { bash: 'echo hi', prompt: 'no' } as unknown as NonNullable<NodeKindEntry['run']>;
  expect(isNodeKindRun(bad)).toBe(false);
  expect(isNodeKindRun({ bash: 'echo hi' })).toBe(true);
});

test('the split registry preserves HQ kit audience and the core default', () => {
  expect(getNodeKind('workflow', 'kit:receipt')?.audience).toBe('hq');
  const prompt = getNodeKind('workflow', 'prompt');
  expect(prompt).toBeDefined();
  expect(nodeKindAudience(prompt!)).toBe('product');
});
