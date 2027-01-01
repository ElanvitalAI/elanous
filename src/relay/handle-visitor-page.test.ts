import { createHash } from 'node:crypto';
import { expect, test } from 'bun:test';
import { enrollmentPolicy } from './enrollment-policy.js';
import { handleVisitorPage } from './handle-visitor-page.js';

const APP = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148', SAFARI = `${APP.replace('Mobile', 'Version/27.0 Mobile')} Safari/604.1`;
const ANDROID = 'Mozilla/5.0 (Linux; Android 16; SM-S931N; wv) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36';

test('inside another app the page leads to the real browser, and only its own script may run', async () => {
  const page = handleVisitorPage('anna', 'ko', false, APP), body = await page.text(), rules = page.headers.get('content-security-policy')!;
  expect(body).toContain('이 창에서는 지문이 안 돼요. 사파리로 열어 주세요.'); expect(body).toContain(`href="x-safari-${enrollmentPolicy.signInPageUrl}"`);
  expect(body).toContain(`data-address="${enrollmentPolicy.signInPageUrl}"`);
  expect(body).toContain('주소를 복사해서'); // not every app passes the Safari address on: then the button does nothing
  const script = /<script>(.*)<\/script>/s.exec(body)![1]!;
  expect(rules).toContain(`script-src 'sha256-${createHash('sha256').update(script).digest('base64')}'`); expect(rules).not.toContain('unsafe'); expect(rules).toContain(`default-src 'none'`);
  const android = await handleVisitorPage('anna', 'ko', false, ANDROID).text(); expect(android).toContain('크롬으로 열어 주세요'); expect(android).not.toContain('x-safari');
});

test('a real browser gets the page as before, without a script', async () => {
  for (const agent of [SAFARI, null, '']) { const page = handleVisitorPage('anna', 'ko', false, agent); expect(page.headers.get('content-security-policy')).not.toContain('script-src'); expect(await page.text()).toBe(await handleVisitorPage('anna', 'ko').text()); }
});

test('nothing of the name of the browser gets into the page, and every address answers alike', async () => {
  const said = `${APP} "><script>alert(1)</script>`, of = async (name: string) => (await handleVisitorPage(name, 'en', false, said).text()).replaceAll(name, 'NAME');
  expect(await of('anna')).not.toContain('alert(1)'); expect(await of('anna')).toBe(await of('nobody')); expect(handleVisitorPage('anna', 'en').headers.get('vary')).toContain('User-Agent');
});
