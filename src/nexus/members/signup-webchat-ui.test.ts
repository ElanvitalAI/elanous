import { expect, test } from 'bun:test';
import { JSDOM } from 'jsdom';
import { renderMemberHomePage, type MemberHomePageInput } from './member-home-page.js';

const base: MemberHomePageInput = {
  name: '회원', email: 'a@example.test', publicId: 'membera',
  referralUrl: 'https://elanous.ai/r/membera', membership: { label: '회원', note: '' },
  connection: { linked: true, recheckUrl: '/v1/members/home' }, siteUrl: 'https://elanous.ai/',
  handleStepUrl: 'https://elanous.ai/members/', myElanous: { handleAddress: 'membera.elanous.app' },
  devices: [], nonce: 'test-nonce',
};

test('ready home retains the handoff link and announces progress without intercepting navigation', () => {
  const page = renderMemberHomePage({ ...base, webChatUrl: '/v1/members/webchat' });
  expect(page).toContain('data-member-webchat-entry href="/v1/members/webchat"');
  expect(page).toContain('data-member-webchat-progress role="status" aria-live="polite" hidden');
  expect(page).toContain('웹채팅으로 연결하고 있어요');
  expect(page).toContain("!event.metaKey&&!event.ctrlKey&&!event.shiftKey&&!event.altKey");
  expect(page).toContain("if(progress)progress.hidden=true");
  expect(page).not.toContain('data-member-webchat-soon');
});

test('not-yet-ready home explains the state, escapes the address, and retains recheck', () => {
  const page = renderMemberHomePage({ ...base, myElanous: { handleAddress: '<member>.elanous.app' } });
  expect(page).toContain('data-member-webchat-soon');
  expect(page).toContain('아직 이 주소에서 웹채팅을 열 수 없어요');
  expect(page).toContain('&lt;member&gt;.elanous.app');
  expect(page).toContain('href="/v1/members/home">웹채팅 상태 다시 확인하기');
  expect(page).not.toContain('data-member-webchat-entry href=');
});

test('unlinked and missing-handle states never offer the chat handoff', () => {
  const unlinked = renderMemberHomePage({ ...base, connection: { ...base.connection, linked: false }, webChatUrl: '/v1/members/webchat' });
  const noHandle = renderMemberHomePage({ ...base, myElanous: { handleAddress: null }, webChatUrl: '/v1/members/webchat' });
  expect(unlinked).toContain('href="#connect-guide"');
  expect(noHandle).toContain('data-member-handle-step');
  expect(unlinked).not.toContain('data-member-webchat-entry href=');
  expect(noHandle).not.toContain('data-member-webchat-entry href=');
});


test('chat handoff announces only a plain click and resets after page restoration', () => {
  const dom = new JSDOM(renderMemberHomePage({ ...base, webChatUrl: '/v1/members/webchat' }), {
    url: 'https://example.test/', runScripts: 'dangerously',
  });
  try {
    const { window } = dom;
    const entry = window.document.querySelector<HTMLAnchorElement>('[data-member-webchat-entry]')!;
    const progress = window.document.querySelector<HTMLElement>('[data-member-webchat-progress]')!;
    window.addEventListener('click', event => event.preventDefault()); // prevent only jsdom navigation, after the page handler
    expect(progress.hidden).toBe(true);
    entry.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true, ctrlKey: true }));
    expect(progress.hidden).toBe(true);
    entry.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true }));
    expect(progress.hidden).toBe(false);
    window.dispatchEvent(new window.Event('pageshow'));
    expect(progress.hidden).toBe(true);
    entry.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true }));
    expect(progress.hidden).toBe(false);
  } finally { dom.window.close(); }
});
