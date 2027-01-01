import { expect, test } from 'bun:test';
import { appWindow, appWindowWords, refusalName, safariAddress } from './app-window.js';

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko)', PHONE = 'Mozilla/5.0 (Linux; Android 16; SM-S931N';
const IPAD = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)', CHROME = 'AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0';

test('a window inside an app is known, and the browser to open is named', () => {
  for (const said of [`${IPHONE} Mobile/15E148`, IPAD, `${IPHONE} Mobile/15E148 KAKAOTALK 26.1.0`, `${IPHONE} Mobile/15E148 Safari/604.1 Instagram 400.0.0 (iPhone17,1)`, `${IPHONE} Mobile/15E148 Safari/604.1 [FBAN/FBIOS;FBAV/500.0]`])
    expect(appWindow(said)).toEqual({ inside: true, browser: 'Safari' });
  for (const said of [`${PHONE}; wv) ${CHROME} Mobile Safari/537.36`, `${PHONE}) ${CHROME} Mobile Safari/537.36 Telegram-Android/12.1`]) expect(appWindow(said)).toEqual({ inside: true, browser: 'Chrome' });
});

test('a real browser, and a page started from the home screen, are left alone', () => {
  for (const said of [`${IPHONE} Version/27.0 Mobile/15E148 Safari/604.1`, `${IPHONE} CriOS/143.0 Mobile/15E148 Safari/604.1`, `${IPHONE} FxiOS/140.0 Mobile/15E148 Safari/605.1.15`, `${IPAD} Version/27.0 Safari/605.1.15`,
    `${PHONE}) ${CHROME} Mobile Safari/537.36`, `Mozilla/5.0 (Windows NT 10.0; Win64; x64) ${CHROME} Safari/537.36`, 'Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0', ''])
    expect(appWindow(said).inside).toBe(false);
  expect(appWindow(`${IPHONE} Mobile/15E148`, true).inside).toBe(false);
});

test('only the name of an error comes out, never an address in it', () => {
  expect([new DOMException('at https://a.example/#new=secret', 'NotAllowedError'), new TypeError('x'), { name: 'https://a.example/#new=secret' }, { name: 'x'.repeat(41) }, 'NotAllowedError', null, undefined].map(refusalName))
    .toEqual(['NotAllowedError', 'TypeError', 'unnamed', 'unnamed', 'unnamed', 'unnamed', 'unnamed']);
});

test('the way to Safari keeps what the address carried', () => {
  expect(safariAddress('https://a.example/#h=anna&new=abc', 'Safari')).toBe('x-safari-https://a.example/#h=anna&new=abc');
  for (const [address, browser] of [['https://a.example/', 'Chrome'], ['https://a.example/', null], ['javascript:alert(1)', 'Safari']] as const) expect(safariAddress(address, browser)).toBeNull();
});

test('both languages name the right browser', () => {
  expect(appWindowWords(true, 'Safari').title).toBe('이 창에서는 지문이 안 돼요. 사파리로 열어 주세요.'); expect(appWindowWords(true, 'Chrome').title).toBe('이 창에서는 지문이 안 돼요. 크롬으로 열어 주세요.');
  expect(appWindowWords(false, 'Chrome').title).toContain('Chrome'); expect(Object.values(appWindowWords(false, null)).join()).not.toMatch(/[가-힣]/);
});

test('each function works when it is written into a page as text', () => {
  const inPage = new Function(`${[appWindow, appWindowWords, refusalName, safariAddress].map(String).join('\n')}; return { appWindow, appWindowWords, refusalName, safariAddress };`)() as typeof import('./app-window.js');
  expect(inPage.appWindow(`${IPHONE} Mobile/15E148`)).toEqual({ inside: true, browser: 'Safari' }); expect(inPage.refusalName(new TypeError('x'))).toBe('TypeError');
  expect(inPage.appWindowWords(true, 'Chrome')).toEqual(appWindowWords(true, 'Chrome')); expect(inPage.safariAddress('https://a.example/', 'Safari')).toBe('x-safari-https://a.example/');
});
