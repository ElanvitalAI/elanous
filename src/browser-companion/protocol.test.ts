// ELANOUS-BROWSER-EXT-COMPANION — pure rules: policy, CDP deny list, refused pages, pairing. Literals (rule 11).
import { describe, expect, test } from 'bun:test';
import shippedPack from '../../graphs/policies/browser-companion.yaml';
import { checkPairingCode, companionPairingLine, deniedCdp, newPairingCode, originAllowed, parseCompanionPolicy, parseExtMessage, refusedNavigation, refusedPage, signInQuestion } from './protocol';

const policy = parseCompanionPolicy();

describe('shipped policy', () => {
  test('loopback port, six-digit codes, group title and the ported deny list', () => {
    expect(policy.hub.port).toBe(47613);
    // 출처: #42727 graphs/policies/browser-companion.yaml pairing (the shipped values, read back literally)
    expect(policy.pairing).toEqual({ codeDigits: 6, codeTtlMs: 300000, maxAttempts: 3, tokenTtlMs: 2592000000, allowedOrigins: ['chrome-extension://'] });
    expect(policy.consent.groupTitle).toBe('Elanous');
    expect(policy.cdpDeniedMethods).toHaveLength(20);
    expect(policy.cdpDeniedDomains).toEqual(['Storage', 'IndexedDB', 'CacheStorage', 'DOMStorage']);
  });
  test('a short code is refused at load', () => {
    expect(() => parseCompanionPolicy({ ...shippedPack, pairing: { ...shippedPack.pairing, code_digits: 4 } })).toThrow('pairing.code_digits must be 6..9');
  });
});

describe('what is never relayed or touched', () => {
  test('cookie, storage and target commands are denied; page commands pass', () => {
    expect(deniedCdp('Network.getAllCookies', policy)).toBe('Network.getAllCookies is not allowed: it reaches other sites or tabs');
    expect(deniedCdp('Storage.getCookies', policy)).not.toBeNull();
    expect(deniedCdp('Target.createTarget', policy)).not.toBeNull();
    expect(deniedCdp('Accessibility.getFullAXTree', policy)).toBeNull();
    expect(deniedCdp('Input.dispatchMouseEvent', policy)).toBeNull();
  });
  test('browser pages, web stores and incognito are refused; ordinary sites pass', () => {
    expect(refusedPage({ url: 'chrome://settings' }, policy)).toBe('pages under chrome:// are never driven');
    expect(refusedPage({ url: 'whale://settings' }, policy)).not.toBeNull();
    expect(refusedPage({ url: 'https://chromewebstore.google.com/detail/x' }, policy)).not.toBeNull();
    expect(refusedPage({ url: 'https://github.com/', incognito: true }, policy)).toBe('incognito tabs are never shared');
    expect(refusedPage({ url: 'https://www.gov.kr/' }, policy)).toBeNull();
    expect(refusedNavigation('javascript:alert(1)', policy)).toBe('only http and https pages can be opened');
    expect(refusedNavigation('https://example.com/', policy)).toBeNull();
  });
  test('only an extension origin may open the socket', () => {
    expect(originAllowed('chrome-extension://abcdef', policy)).toBe(true);
    expect(originAllowed('https://evil.example', policy)).toBe(false);
    expect(originAllowed(null, policy)).toBe(false);
  });
});

describe('pairing', () => {
  test('right code within the window pairs; wrong tries count to three; expiry ends it', () => {
    const s = newPairingCode(6, 1000);
    expect(s.code).toMatch(/^\d{6}$/);
    expect(checkPairingCode({ ...s }, s.code, 1000 + 299999, policy)).toEqual({ ok: true });
    expect(checkPairingCode({ ...s }, s.code, 1000 + 300001, policy)).toEqual({ ok: false, reason: 'expired' });
    // 출처: #42727 test fixture pairing state (a known code issued at t=0, no tries yet)
    const t = { code: '123456', issuedAt: 0, attempts: 0 };
    expect(checkPairingCode(t, '000000', 1, policy)).toEqual({ ok: false, reason: 'wrong-code' });
    expect(checkPairingCode(t, '000001', 1, policy)).toEqual({ ok: false, reason: 'wrong-code' });
    expect(checkPairingCode(t, '000002', 1, policy)).toEqual({ ok: false, reason: 'too-many-tries' });
    expect(checkPairingCode(t, '123456', 1, policy)).toEqual({ ok: false, reason: 'too-many-tries' });
    // 출처: #42727 test fixture pairing state (spaces typed inside the code are ignored)
    expect(checkPairingCode({ code: '123456', issuedAt: 0, attempts: 0 }, '123 456', 1, policy)).toEqual({ ok: true });
  });
  test('status line: code with minutes left; expired says to ask again; no pairing → nothing', () => {
    // 출처: literal fixture — a code expiring 4 min 30 s after «now» (2026-12-04T00:00:00Z)
    const now = Date.parse('2026-12-04T00:00:00.000Z');
    expect(companionPairingLine({ code: '482913', expiresAt: '2026-12-04T00:04:30.000Z' }, now))
      .toBe('Pairing code: 482913  · expires in 5 min (2026-12-04T00:04:30.000Z) — open the Elanous side panel in your browser and type it');
    expect(companionPairingLine({ code: '482913', expiresAt: '2026-12-03T23:59:00.000Z' }, now))
      .toBe('Pairing code: 482913  · expired — a new code is issued on the next try; run status again — open the Elanous side panel in your browser and type it');
    expect(companionPairingLine(undefined, now)).toBeNull();
    expect(companionPairingLine({ code: 1 }, now)).toBeNull();
  });
  test('wire messages: unknown shapes are dropped', () => {
    expect(parseExtMessage('{"type":"hello","code":"1"}')).toEqual({ type: 'hello', code: '1' });
    expect(parseExtMessage('{"type":"result","id":3,"ok":true,"result":{}}')).toEqual({ type: 'result', id: 3, ok: true, result: {} });
    expect(parseExtMessage('{"type":"result","id":"3","ok":true}')).toBeNull();
    expect(parseExtMessage('not json')).toBeNull();
  });
});

describe('saved sign-ins (ELANOUS-BROWSER-EXT-ACCOUNT)', () => {
  test('the shipped credentials section: desktop id rules, https only, a 0600 consent file, a question shorter than a request', () => {
    // 출처: graphs/policies/browser-companion.yaml credentials (the shipped values, read back literally)
    expect(policy.credentials).toEqual({ idPrefix: 'site:', usernameSuffix: ':username', passwordSuffix: ':password', httpHosts: ['localhost', '127.0.0.1'], consentFile: 'site-consent.json', consentWaitMs: 15000 });
  });
  test('a question that outlives the request is refused at load', () => {
    expect(() => parseCompanionPolicy({ ...shippedPack, credentials: { ...shippedPack.credentials, consent_wait_ms: 20000 } })).toThrow('credentials.consent_wait_ms must be shorter than hub.request_timeout_ms');
  });
  test('the side-panel question names the site and the fields', () => {
    expect(signInQuestion('github.com', 'password')).toEqual({
      message: 'Fill your saved sign-in for github.com?',
      detail: 'Elanous fills your saved password for github.com into this tab. The agent never sees it.',
      buttons: { once: 'Allow once', always: 'Always allow', deny: "Don't allow" },
    });
  });
});
