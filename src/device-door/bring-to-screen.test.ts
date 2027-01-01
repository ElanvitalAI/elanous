import { describe, expect, test } from 'bun:test';
import { screenWish } from './bring-to-screen.js';

describe('a wish to show a result on a screen', () => {
  test('recognises a named screen and the unnamed large screen', () => {
    expect(screenWish('이거 거실 화면에 보여 줘')).toEqual({ target: '거실' });
    expect(screenWish('그것 벽 화면에 띄워 줘')).toEqual({ target: '벽' });
    expect(screenWish('이거 큰 화면에 보여 줘')).toEqual({});
    expect(screenWish('이거 화면에 보여 줘')).toEqual({});
    expect(screenWish('show it on the wall')).toEqual({ target: 'wall' });
    expect(screenWish('show it on the largest screen')).toEqual({});
  });
  test('does not intercept an ordinary job', () => {
    expect(screenWish('그림을 그려 줘')).toBeUndefined();
    expect(screenWish('show me the wall')).toBeUndefined();
  });
});
