import { expect, test } from 'bun:test';
import { JSDOM } from 'jsdom';
import { pinBrowserClick } from './browser-pending-click.js';
import { REFERENCE_SELECTOR } from './browser-references.js';
import { browserApprovalWords } from './browser-approval-words.js';
import { pageDevice } from '../ux-sim/sim-world/browser/page-press-device.js';

test.each([
  ['<span id="tip">Download raw file</span><button aria-labelledby="tip"><svg></svg></button>', 'Download raw file'],
  ['<button title="Copy"><svg></svg></button>', 'Copy'],
  ['<button>\n  <img alt="Next page"></button>', 'Next page'],
  ['<button aria-label="Save">x</button>', 'Save'],
  ['<button><svg></svg></button>', '이름 없는 버튼'],
])('the card names the button the way a person would find it: %s', async (html, name) => {
  const dom = new JSDOM(html, { url: 'https://practice.invalid/', runScripts: 'outside-only' });
  try {
    const eval_ = (expression: string) => dom.window.eval(`((__elanousRefElement) => (${expression}))(document.querySelector('button'))`);
    const pin = await pinBrowserClick(async (_method, args) => ({ result: { value: eval_(String(args!.expression)) } }), REFERENCE_SELECTOR, false, async () => {}, 'ko');
    expect(pin.summary.button).toBe(name);
    expect(JSON.stringify(pin.summary)).not.toContain('__elanous');
  } finally { dom.window.close(); }
});

test('the app\'s own questions have Korean words', () => {
  for (const text of ['Let Elanous open {host}?', 'It is working on {sites} and asked for another site.', 'Open this site', 'Not now', 'Let Elanous give this file to {host}?',
    'The site can receive it as soon as it is chosen.', 'Give this file', 'Fill the authenticator code for {host}?', 'Fill once', 'Cancel']) {
    const korean = browserApprovalWords(text, 'ko');
    expect(korean).toMatch(/[가-힣]/);
    for (const slot of text.match(/\{\w+\}/g) ?? []) expect(korean).toContain(slot);
  }
});

test('pressing a form’s own button counts as sending it, and its mark holds nothing of the password', async () => {
  const press = async (password: string, button = '<button>Save</button>') => {
    const dom = new JSDOM(`<form method="post" action="/save"><input name="theme" value="dark"><input type="password" name="pin" value="${password}">${button}</form>`, { url: 'https://practice.invalid/', runScripts: 'outside-only' });
    dom.window.document.querySelector('form')!.addEventListener('submit', event => event.preventDefault());
    try {
      const pin = await pinBrowserClick(pageDevice(dom.window, 'button'), 'button', false, async () => {});
      return await pin.run() as { submitted?: boolean; formMethod?: string; formDigest?: string };
    } finally { dom.window.close(); }
  };
  const first = await press('made-up-one');
  expect(first).toMatchObject({ submitted: true, formMethod: 'POST' });
  expect(first.formDigest).toBeString();
  expect((await press('made-up-two')).formDigest).toBe(first.formDigest);
  expect((await press('made-up-one', '<button type="button">Show</button>')).submitted).toBe(false);
});
