import { describe, expect, test } from 'bun:test';
import { createActiveBlockedBanner, evaluateBlockedBannerTurn } from './blocked-banner.js';

const succeeded = (result: unknown) => (result as { exitCode?: number })?.exitCode === 0;
const row = (command: string, exitCode: number) => ({ role: 'tool', toolName: 'Bash', toolArgs: { command }, toolResult: { exitCode } });
const makeActive = (rows = [row('test -f /tmp/health', 1)]) => createActiveBlockedBanner({ reasonCode: 'HUMAN_DECISION', detail: 'plan-blocked', reasonText: 'Bash health check failed', bannerLine: '⏸ Blocked: Bash health check failed — a person is needed', rows, toolSucceeded: succeeded });
const verdict = (active: ReturnType<typeof makeActive>, rows: ReturnType<typeof row>[], planKind: 'gap' | 'done' | 'continue' | 'waiting' = 'gap') => evaluateBlockedBannerTurn({ active, failed: false, planKind, rows, toolSucceeded: succeeded, replyAsksHuman: false, madeProgress: true, goalComplete: planKind === 'done' });

describe('blocked_banner_stale same cause', () => {
  test('clears only after the identical failed call succeeds', () => {
    expect(verdict(makeActive(), [row('test -f /tmp/health', 0)]).action).toBe('clear');
  });
  test('retains on unresolved or a different call in the same tool group even with completed plan', () => {
    expect(verdict(makeActive(), [row('test -f /tmp/health', 1)]).action).toBe('keep');
    expect(verdict(makeActive(), [row('true', 0)], 'done').action).toBe('keep');
    expect(verdict(makeActive(), [], 'continue').action).toBe('keep');
  });
  test('cause group pinned without per-call identity resolves on group success (16:47 shape)', () => {
    // The blocking turn supplied no tool rows — fingerprint evidence was never captured. A success in the
    // pinned cause group re-verifies the same cause (matches the landed FU test in blocked-banner-stale.test.ts).
    expect(verdict(makeActive([]), [row('true', 0)], 'done').action).toBe('clear');
    expect(verdict(makeActive([]), [row('true', 0)]).action).toBe('clear');
    expect(verdict(makeActive([]), []).action).toBe('keep');
  });
  test('genuinely ambiguous cause failures require every distinct failed call to succeed', () => {
    const active = makeActive([row('false', 1), row('ls /tmp/health', 1)]);
    expect(verdict(active, [row('false', 0)]).action).toBe('keep');
    expect(verdict(active, [row('false', 0), row('ls /tmp/health', 0)]).action).toBe('clear');
  });
  test('unrelated tool rows do not block a pinned-call resolution', () => {
    // One failed cause call + one unrelated success → identity stays pinned to the failed call.
    expect(verdict(makeActive([row('false', 1), row('other', 0)]), [row('false', 0)]).action).toBe('clear');
  });
  test('reason text without any tool evidence falls back to turn signals', () => {
    const noTool = createActiveBlockedBanner({ reasonCode: 'HUMAN_DECISION', detail: 'plan-blocked', reasonText: 'a person must pick the vendor', bannerLine: '⏸ Blocked: a person must pick the vendor — a person is needed', rows: [], toolSucceeded: succeeded });
    expect(noTool.causeTools).toEqual([]);
    expect(verdict(noTool, [], 'done').action).toBe('clear');
    expect(verdict(noTool, []).action).toBe('keep');
  });
});
