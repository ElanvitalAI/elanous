import { expect, test } from 'bun:test';
import { appendFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { capsuleRefusal, recordCapsuleOverride } from './capsule-refusal.js';
import { vetoFor } from './land-graph.js';

test('only a recorded human reason for this exact PR head releases a capsule hold', () => {
  const root = mkdtempSync(join(tmpdir(), 'capsule-hold-'));
  const head = 'a'.repeat(40);
  const pr = { number: 17, head, state: 'OPEN' as const, base: 'main', draft: false, title: '', author: 'any', files: [], body: 'workspace-requires-child-harness: subagent result not exported' };
  const deps = { org: {}, stateRoot: root };
  try {
    expect(vetoFor(deps, {}, pr)).toBe('Capsule security refusal: workspace-requires-child-harness: subagent result not exported');
    expect(vetoFor(deps, {}, { ...pr, body: 'normal' })).toBeNull();
    expect(() => recordCapsuleOverride(root, 17, head, ' ', 'CROWN')).toThrow();
    expect(() => recordCapsuleOverride(root, 17, head, 'reason', 'OP')).toThrow();
    expect(() => recordCapsuleOverride(root, 17, 'short', 'reason', 'CROWN')).toThrow();
    recordCapsuleOverride(root, 17, head, 'Manually inspected', 'CROWN', new Date('2026-12-24T00:00:00Z'));
    expect(vetoFor(deps, {}, pr)).toBeNull();
    expect(vetoFor(deps, {}, { ...pr, head: 'b'.repeat(40) })).toContain('Capsule security refusal');
    expect(vetoFor(deps, {}, { ...pr, number: 18 })).toContain('Capsule security refusal');
    const file = join(root, 'land-graph', 'capsule-refusal-overrides.jsonl');
    expect(JSON.parse(readFileSync(file, 'utf8')).reason).toBe('Manually inspected');
    appendFileSync(file, '{broken\n');
    expect(capsuleRefusal(root, { ...pr, head: 'b'.repeat(40) })).toContain('Capsule security refusal');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
