// DESKTOP-ELAN-STAGE — the page helpers of the chat's Elan stage. Literal expectations (rule 11).
import { describe, expect, test } from 'bun:test';
import { nodeKindWord, organForChat, organMoves, stageOrganToFollow, stageKey, stageMotion, tileElapsed, tileStatusWord } from './elan-stage-client';
import type { OrganSummary } from './work-canvas';

const organ = (over: Partial<OrganSummary>): OrganSummary => ({ organ: 'o', title: null, project: 'p', gen: 1, lastSeq: 1, lastAt: '2026-12-04T00:00:00.000Z', dissolved: false, ...over });
const key = (k: string, mods: Partial<{ metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean; code: string }> = {}) =>
  ({ key: k, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, ...mods });

describe('Elan stage page helpers', () => {
  test('the chat blooms for the newest working organ of its own project only', () => {
    const list = [
      organ({ organ: 'old', lastAt: '2026-12-04T00:00:00.000Z' }),
      organ({ organ: 'new', lastAt: '2026-12-04T00:05:00.000Z' }),
      organ({ organ: 'done', lastAt: '2026-12-04T00:09:00.000Z', dissolved: true }),
      organ({ organ: 'other', project: 'q', lastAt: '2026-12-04T00:10:00.000Z' }),
    ];
    expect(organForChat(list, 'p')?.organ).toBe('new');
    expect(organForChat(list, 'zzz')).toBe(null);
    expect(organForChat(list, null)).toBe(null);
  });

  test('⌘1–9 focus (Ctrl too) · ⌘⇧T folds · anything else is not the stage\'s', () => {
    expect(stageKey(key('1', { metaKey: true }), 9)).toEqual({ kind: 'focus', index: 0 });
    expect(stageKey(key('5', { ctrlKey: true }), 9)).toEqual({ kind: 'focus', index: 4 });
    expect(stageKey(key('T', { metaKey: true, shiftKey: true }), 9)).toEqual({ kind: 'toggle' });
    expect(stageKey(key('t', { ctrlKey: true, shiftKey: true, code: 'KeyT' }), 9)).toEqual({ kind: 'toggle' });
    expect(stageKey(key('1'), 9)).toBe(null);
    expect(stageKey(key('7', { metaKey: true }), 6)).toBe(null);
    expect(stageKey(key('1', { metaKey: true, altKey: true }), 9)).toBe(null);
    expect(stageKey(key('0', { metaKey: true }), 9)).toBe(null);
  });

  test('status words, kind badge, motion preference', () => {
    expect(['running', 'needs-you', 'rework', 'failed', 'stopped', 'done', 'down', 'joining', 'idle'].map((s) => tileStatusWord(s as never).label))
      .toEqual(['Working', 'Needs you', 'Rework', 'Failed', 'Stopped', 'Done', 'Down', 'Joining', 'Idle']);
    expect(tileStatusWord('rework').dot).toBe('need');
    expect(nodeKindWord({ nodeKind: 'llm', nodeKindDerived: false })).toBe('LLM');
    expect(nodeKindWord({ nodeKind: 'decision', nodeKindDerived: true })).toBe('Decision*');
    expect(nodeKindWord({ nodeKind: null, nodeKindDerived: false })).toBe(null);
    expect([stageMotion(true, false), stageMotion(true, true), stageMotion(false, false)]).toEqual([true, false, false]);
  });

  test('elapsed runs on the organ\'s own clock, plus wall time only while the tile is working', () => {
    const tile = { since: '2026-12-03T16:10:00.000Z', status: 'running' } as never;
    expect(tileElapsed(tile, { clock: '2026-12-03T16:11:05.000Z' }, 2000)).toBe(67000);
    expect(tileElapsed({ since: '2026-12-03T16:10:00.000Z', status: 'done' } as never, { clock: '2026-12-03T16:11:05.000Z' }, 2000)).toBe(65000);
    // a finished node stops at its end line, however far the organ's clock moves on
    expect(tileElapsed({ since: '2026-12-03T16:10:00.000Z', until: '2026-12-03T16:10:09.000Z', status: 'done' } as never, { clock: '2026-12-03T16:20:00.000Z' }, 2000)).toBe(9000);
    expect(tileElapsed({ since: null, status: 'idle' } as never, { clock: '2026-12-03T16:11:05.000Z' }, 0)).toBe(null);
  });
});

describe('organ starts and ends on the list (DESKTOP-SIDE-PANEL-WORK)', () => {
  test('the first read is the past · a new organ starts · a live one that ended dissolves · a new gen starts again', () => {
    const first = organMoves(null, [organ({ organ: 'old' }), organ({ organ: 'gone', dissolved: true })]);
    expect([first.started, first.dissolved]).toEqual([[], []]);
    const a = organMoves(first.seen, [organ({ organ: 'old' }), organ({ organ: 'gone', dissolved: true }), organ({ organ: 'a', project: null })]);
    expect([a.started, a.dissolved]).toEqual([['a'], []]);
    const same = organMoves(a.seen, [organ({ organ: 'old' }), organ({ organ: 'a' })]);
    expect([same.started, same.dissolved]).toEqual([[], []]);
    const end = organMoves(same.seen, [organ({ organ: 'old', dissolved: true }), organ({ organ: 'a', dissolved: true })]);
    expect([end.started, end.dissolved]).toEqual([[], ['old', 'a']]);
    const again = organMoves(end.seen, [organ({ organ: 'a', gen: 2 })]);
    expect([again.started, again.dissolved]).toEqual([['a'], []]);
  });
});

describe('stageOrganToFollow (CUSTOMER-A-REHEARSAL-1208 D5)', () => {
  const o = (organ: string, lastAt: string, dissolved = false, project = 'p') => ({ organ, title: null, project, gen: 1, lastSeq: 1, lastAt, dissolved });
  test('moves to a newer run, stays on the newest, never falls back to an older live one', () => {
    const old = o('old', '2026-12-08T03:11:00Z');
    const fresh = o('new', '2026-12-08T03:16:00Z');
    const done = o('new', '2026-12-08T03:20:00Z', true);
    expect(stageOrganToFollow([old], 'p', null)?.organ).toBe('old');
    expect(stageOrganToFollow([fresh, old], 'p', { organ: 'old', lastAt: old.lastAt })?.organ).toBe('new');
    expect(stageOrganToFollow([fresh, old], 'p', { organ: 'new', lastAt: fresh.lastAt })?.organ).toBe('new');
    expect(stageOrganToFollow([done, old], 'p', { organ: 'new', lastAt: fresh.lastAt })).toBe(null);
  });
});
