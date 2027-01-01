import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

describe('TV pause cover', () => {
  test('a reconnect does not replace the calm line with a joining page', () => {
    let news: (message: Record<string, unknown>) => void = () => { throw new Error('line not opened'); };
    const home: any = { el: (_tag: string, cls: string, text: string) => ({ cls, text }), add: (element: unknown) => element, button: () => ({}), draw() {}, take() {}, unrule() {} };
    const kept = { address: '127.0.0.1:31418' };
    runInNewContext(readFileSync('apps/stage-devices/tv/home/mine.js', 'utf8'), {
      window: { HOME: home }, navigator: { userAgent: '' },
      localStorage: { getItem: () => JSON.stringify(kept), setItem() {}, removeItem() {} },
      ELANOUS_LINE: { deviceLine: (options: { news: typeof news }) => { news = options.news; return { stop() {} }; } },
      setInterval() {},
    });
    news({ k: 'welcome', name: 'TV', may: [] });
    news({ k: 'pause', text: 'Please wait.' });
    expect(home.cover()).toEqual({ cls: 'pause', text: 'Please wait.' });
    news({ k: 'lost' });
    expect(home.cover()).toEqual({ cls: 'pause', text: 'Please wait.' });
    news({ k: 'welcome', name: 'TV', may: [] });
    expect(home.cover()).toEqual({ cls: 'pause', text: 'Please wait.' });
    news({ k: 'resume' });
    expect(home.cover).toBeNull();
  });
});
