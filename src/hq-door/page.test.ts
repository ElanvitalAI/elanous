// The page's script is written out, because the installed form of Elanous packs and renames functions. Here it is held against the piece it repeats.
import { expect, test } from 'bun:test';
import { appWindow, appWindowWords, refusalName, safariAddress } from '../members/app-window.js';
import { DOOR_SCRIPT } from './page.js';

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko)';
const ANDROID = 'Mozilla/5.0 (Linux; Android 16; SM-F966N)';
const NAMES = [`${IPHONE} Version/27.0 Mobile/15E148 Safari/604.1`, `${IPHONE} Mobile/15E148`, `${IPHONE} CriOS/140.0 Mobile/15E148 Safari/604.1`, `${IPHONE} Version/27.0 Safari/604.1 KAKAOTALK 11.0`, `${IPHONE} Safari/604.1 Line/14.0`, `${IPHONE} Safari/604.1 NAVER(inapp)`,
  `${ANDROID} AppleWebKit/537.36 Chrome/140.0 Mobile Safari/537.36`, `${ANDROID.replace(')', '; wv)')} AppleWebKit/537.36 Version/4.0 Chrome/140.0 Safari/537.36`, `${ANDROID} Chrome/140.0 Telegram-Android/12.0`,
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/27.0 Safari/605.1.15', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/140.0 Safari/537.36', ''];

test('the script of the door parses, and its written-out answers are those of the common piece', () => {
  new Function(DOOR_SCRIPT);
  expect(DOOR_SCRIPT).not.toContain('native code');
  const [shared] = DOOR_SCRIPT.split('// -- end of the shared answers');
  const page = new Function(`${shared}; return { appWindow, refusalName, safariAddress, appWindowWords };`)() as {
    appWindow: typeof appWindow; refusalName: typeof refusalName; safariAddress: typeof safariAddress; appWindowWords: (browser: 'Safari' | 'Chrome' | null) => Record<string, string> };
  for (const name of NAMES) for (const home of [false, true]) expect(page.appWindow(name, home)).toEqual(appWindow(name, home));
  for (const error of [new DOMException('x', 'NotAllowedError'), new TypeError('x'), { name: '<b>' }, null, 'x', undefined]) expect(page.refusalName(error)).toBe(refusalName(error));
  for (const browser of ['Safari', 'Chrome', null] as const) {
    for (const to of ['https://hq.example.app/#join=x', 'http://hq.example.app/']) expect(page.safariAddress(to, browser)).toBe(safariAddress(to, browser));
    expect(page.appWindowWords(browser)).toEqual({ ...appWindowWords(true, browser) });
  }
});
