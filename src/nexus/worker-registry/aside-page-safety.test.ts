import { expect, test } from 'bun:test';
import { JSDOM } from 'jsdom';
import { asidePageSafety } from './browser-drivers.js';
import { parseBrowserWorkerPolicy } from './browser-providers.js';

const policy = { expectedOrigin: 'https://board.example', paymentFields: ['input[autocomplete^="cc-"]'],
  paymentFrames: ['checkout.stripe.com'], paymentMarkers: ['pay now'], humanUrls: ['accounts.google.com', 'recaptcha.net'],
  humanMarkers: ['approve the sign-in'], otpFields: ['input[autocomplete="one-time-code"]'], maxFrames: parseBrowserWorkerPolicy().asideMaxFrames };

function inspect(html: string, url = 'https://board.example/work') {
  const dom = new JSDOM(html, { url, runScripts: 'outside-only' });
  try {
    const check = dom.window.eval(`(${asidePageSafety.toString()})`) as typeof asidePageSafety;
    return check(policy);
  } finally { dom.window.close(); }
}

test('Aside continuation stops at credentials, payment, uninspectable frames and changed origins', () => {
  expect(inspect('<main>Release board</main>')).toEqual({ ok: true });
  for (const html of ['<input type="password">', '<input autocomplete="one-time-code">',
    '<input autocomplete="cc-number">', '<main>Pay now</main>', '<iframe src="https://checkout.stripe.com/"></iframe>']) {
    expect(inspect(html)).toEqual({ ok: false, reason: 'human-action-required' });
  }
  expect(inspect('<main>Board</main>', 'https://other.example/')).toEqual({ ok: false, reason: 'navigation-changed' });
  expect(inspect('<iframe src="https://other.example/"></iframe>')).toEqual({ ok: false, reason: 'page-unverified' });
});
