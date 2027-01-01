import { describe, expect, test } from 'bun:test';
import { run } from './desktop-bars-korean';

describe('desktop/DESKTOP-BARS-KOREAN', () => {
  test('localizes browser toolbar and right panel without changing English mode', () => {
    expect(run()).toEqual({ ok: true, browserKoTitle: '브라우저 도구 모음', panelKoTitle: '옆 패널' });
  });
});
