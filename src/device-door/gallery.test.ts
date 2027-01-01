import { describe, expect, test } from 'bun:test';
import { nextWallDrawing } from './gallery.js';
import type { RawWork } from './what-it-sees.js';

const viewer = { may: ['see'] as const, titles: true, answers: true };
const drawing = (id: string, start: number): RawWork => ({ id, text: `그림 ${id}`, picture: '<svg><path d="M0 0"/></svg>', status: 'done', start, summary: '', seats: [] });

describe('nextWallDrawing', () => {
  test('cycles over completed drawings in order without growing the ordinary list', () => {
    const work = [drawing('b', 2), drawing('a', 1), drawing('c', 3), drawing('d', 4)];
    let after: string | undefined;
    const shown = Array.from({ length: 5 }, () => { const item = nextWallDrawing(work, viewer, 0, after); after = item?.i; return after; });
    expect(shown).toEqual(['a', 'b', 'c', 'd', 'a']);
  });
  test('does not select a removed drawing or one before the evening', () => {
    expect(nextWallDrawing([drawing('old', 1), drawing('kept', 3)], viewer, 2, 'removed')?.i).toBe('kept');
    expect(nextWallDrawing([], viewer, 0, 'removed')).toBeUndefined();
  });
  test('never sends a drawing during work or without permission for answers', () => {
    const active = { ...drawing('active', 2), status: 'running' as const };
    expect(nextWallDrawing([drawing('a', 1), active], viewer, 0)).toBeUndefined();
    expect(nextWallDrawing([drawing('a', 1)], { ...viewer, answers: false }, 0)).toBeUndefined();
    expect(nextWallDrawing([drawing('a', 1)], { ...viewer, may: [] }, 0)).toBeUndefined();
  });
});
