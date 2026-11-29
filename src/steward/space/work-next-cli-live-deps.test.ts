import { describe, expect, test } from 'bun:test';
import { liveWorkNextDeps } from './work-next-cli.js';
import { liveWorkNextBoards, liveWorkNextContext } from '../../kit/work-pull/board-walk-live.js';

// KNOCK-USES-WORK-NEXT — the extracted live wiring (shared by `eln work next` and the TUI knock) keeps the caller's clock/version.
describe('liveWorkNextDeps', () => {
  test('passes version and now through and exposes the full claim wiring', () => {
    const deps = liveWorkNextDeps('tc-h-1', { version: '9.9.9', now: 1_700_000_000_000 });
    expect(deps.version).toBe('9.9.9');
    // WORK-NEXT-AFTER-CUT — an explicit --version wins over the working-version resolver and is recorded as such.
    expect(deps.versionReason).toBe('explicit');
    expect(deps.versionLine).toBeUndefined();
    expect(deps.now()).toBe(1_700_000_000_000);
    for (const key of ['cells', 'scopeOf', 'lastActiveMs', 'waitOf', 'swap', 'record', 'isCoordinator', 'isJudge', 'priorityOrder', 'blockOf', 'resume'] as const) {
      expect(typeof deps[key]).toBe('function');
    }
  });

  test('WORK-NEXT-CURRENT-BOARD-FIRST — an explicit --version walks that one board only (no fallthrough)', () => {
    const boards = liveWorkNextBoards('tc-h-1', { version: '9.9.9', now: 1_700_000_000_000 });
    expect(boards.versions).toEqual(['9.9.9']);
    const deps = boards.depsFor('9.9.9');
    expect([deps.version, deps.versionReason]).toEqual(['9.9.9', 'explicit']);
  });

  test('one shared context serves every board of a walk (same clock)', () => {
    const ctx = liveWorkNextContext(1_700_000_000_000);
    const a = liveWorkNextDeps('tc-h-1', { version: '9.9.9', ctx });
    const b = liveWorkNextDeps('tc-h-2', { version: '9.9.10', ctx });
    expect([a.now(), b.now(), a.version, b.version]).toEqual([1_700_000_000_000, 1_700_000_000_000, '9.9.9', '9.9.10']);
  });
});
