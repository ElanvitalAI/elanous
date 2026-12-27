import { afterEach, describe, expect, test } from 'bun:test';
import { JSDOM } from 'jsdom';
import { BOOT_WATCH_SCRIPT, bootWatch, type BootWatchTimes } from './boot-watch';

const TIMES: BootWatchTimes = { sayMs: 300, quietMs: 900, askGapMs: 20, askLimitMs: 200, most: 3 };
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
let open: JSDOM | undefined;
afterEach(() => { open?.window.close(); open = undefined; });

/** A page whose own code has not run yet. `answers` = what the server says when the watch asks. */
function page(answers: () => Response | Promise<Response>, again = 0, language = 'ko-KR') {
  open = new JSDOM('<!doctype html><html><head></head><body></body></html>', { url: 'https://hq.test/app/?a=1#ticket=kept' }); const w = open.window, seen = { asked: [] as string[], reloads: 0 };
  if (again) w.sessionStorage.setItem('elanous.boot.again', String(again));
  const view = new Proxy(w, { get(target, key) {
    if (key === 'fetch') return async (path: string) => { seen.asked.push(path); return answers(); };
    if (key === 'location') return { pathname: '/app/', search: '?a=1', reload: () => { seen.reloads++; } };
    if (key === 'navigator') return { language };
    if (key === 'performance') return { getEntriesByType: () => [] };
    const value = Reflect.get(target, key); return typeof value === 'function' && /^(set|clear|add)/.test(String(key)) ? value.bind(target) : value;
  } });
  bootWatch(view as never, TIMES);
  const lost = () => { const s = w.document.createElement('script'); w.document.head.append(s); s.dispatchEvent(new w.Event('error')); };
  return { w, seen, lost, said: () => w.document.querySelector('[data-elanous-boot-watch]')?.textContent ?? '' };
}

describe('PAGE-NEVER-STAYS-WHITE', () => {
  test('a script that did not arrive: says so, waits for the server, then opens the page again', async () => {
    let up = false;
    const p = page(() => { if (!up) throw new TypeError('no line'); return new Response('ok'); });
    p.lost(); await pause(120);
    expect(p.said()).toContain('연결이 잠깐 끊겼어요'); expect(p.said()).toContain('다시 열기');
    expect(p.seen.reloads).toBe(0); expect(p.seen.asked[1]).toBe('/app/?a=1'); // asked again, not once
    up = true; await pause(120);
    expect(p.seen.reloads).toBe(1); expect(p.seen.asked[0]).toBe('/app/?a=1');
    expect(p.w.sessionStorage.getItem('elanous.boot.again')).toBe('1');
  });

  test('a file that fails before the page has a body: the words come as soon as there is one', async () => {
    const p = page(() => { throw new TypeError('offline'); }), body = p.w.document.body; body.remove(); p.lost(); await pause(60);
    expect(p.said()).toBe(''); p.w.document.documentElement.append(body); await pause(350);
    expect(p.said()).toContain('연결이 잠깐 끊겼어요'); expect(p.seen.reloads).toBe(0);
  });

  test('an answer that is not the page (502) is not «back»', async () => {
    const p = page(() => new Response('', { status: 502 })); p.lost(); await pause(120);
    expect(p.seen.reloads).toBe(0);
  });

  test('after three in a row it leaves the button to the person', async () => {
    const p = page(() => new Response('ok'), 3, 'en-US'); p.lost(); await pause(80);
    expect(p.seen.reloads).toBe(0); expect(p.said()).toContain('The connection dropped');
    p.w.document.querySelector('button')!.click(); expect(p.seen.reloads).toBe(1);
  });

  test('a page that started: no words, nothing asked, and the count begins anew', async () => {
    const p = page(() => new Response('ok'), 2);
    p.w.document.documentElement.dataset.elanousStarted = '1'; p.lost(); await pause(1300);
    expect(p.said()).toBe(''); expect(p.seen).toEqual({ asked: [], reloads: 0 });
    expect(p.w.sessionStorage.getItem('elanous.boot.again')).toBeNull();
  });

  test('it started while the server was being asked: not opened again', async () => {
    let answer = (_: Response) => {}; const p = page(() => new Promise<Response>((r) => { answer = r; })); p.lost(); await pause(40);
    p.w.document.documentElement.dataset.elanousStarted = '1'; answer(new Response('ok')); await pause(80);
    expect(p.seen.reloads).toBe(0);
  });

  test('a computer without a line (the desktop app opened offline): it waits and asks, it never opens again in a circle', async () => {
    const p = page(() => { throw new TypeError('offline'); }); p.lost(); p.lost(); await pause(600);
    expect(p.seen.reloads).toBe(0); expect(p.said()).toContain('이어지면 다시 열게요');
  });

  test('silence without an error: words first, then again once nothing new has come', async () => {
    const p = page(() => new Response('ok')); await pause(650);
    expect(p.said()).toContain('여는 중이에요'); expect(p.seen.reloads).toBe(0);
    await pause(800); expect(p.seen.reloads).toBe(1);
  });

  test('the words go away when the page starts late', async () => {
    const p = page(() => new Response('ok')); await pause(650);
    p.w.document.documentElement.dataset.elanousStarted = '1'; await pause(350);
    expect(p.said()).toBe('');
  });

  test('the text in the page stands alone', () => {
    expect(() => new Function(BOOT_WATCH_SCRIPT)).not.toThrow();
    expect(BOOT_WATCH_SCRIPT).not.toContain('</script'); expect(BOOT_WATCH_SCRIPT).not.toMatch(/\b_(async|to|object|extends|interop)\w*/);
  });
});
