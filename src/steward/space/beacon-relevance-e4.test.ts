// Isolated synthetic events for #40469: task evidence, not unrelated dirty WIP, controls PR relevance.
import { describe, expect, test } from 'bun:test';
import { resolveWriterCheck, type WriterCheckPorts } from './writer-resolver.js';

const hand = (refs: string[]) => ({ reason: 'OWNER_UNKNOWN', blockedSeat: 'TC-H-TEST', refs });
const ports = (overrides: Partial<WriterCheckPorts> = {}): WriterCheckPorts => ({
  worktreeOf: () => '/synthetic/worktree',
  uncommitted: () => ['unrelated.ts'],
  openPrs: () => [{ number: 42, branch: 'author/feature', files: ['feature.ts'] }],
  recentCommits: () => [],
  ...overrides,
});

describe('BEACON relevance synthetic events', () => {
  test('explicit PR with matching task path resolves to its branch', () => {
    const result = resolveWriterCheck(hand(['pr:42', 'path:feature.ts']), ports());
    expect(result?.kind).toBe('resolve');
    if (result?.kind === 'resolve') expect(result.answer).toContain('PR #42');
  });
  test('explicit unrelated PR escalates even when dirty WIP matches it', () => {
    const result = resolveWriterCheck(hand(['pr:42', 'path:feature.ts']), ports({
      uncommitted: () => ['other.ts'],
      openPrs: () => [{ number: 42, branch: 'other', files: ['other.ts'] }],
    }));
    expect(result?.kind).toBe('escalate');
    if (result?.kind === 'escalate') expect(result.why).toContain('relevance');
  });
  test('PR lookup failure escalates rather than claiming no writer', () => {
    const result = resolveWriterCheck(hand(['path:feature.ts']), ports({ openPrs: () => { throw new Error('offline'); } }));
    expect(result?.kind).toBe('escalate');
    if (result?.kind === 'escalate') expect(result.why).toContain('lookup failed');
  });
  test('an explicit PR without task paths is not trusted', () => {
    const result = resolveWriterCheck(hand(['pr:42']), ports());
    expect(result?.kind).toBe('escalate');
  });
});
