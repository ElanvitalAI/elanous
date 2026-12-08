import { expect, test } from 'bun:test';
import { isOAuthCallback, oauthNextStep, onAutoHost, parseOAuthRequest } from './browser-oauth.js';
import { desktopBrowserPolicy } from '../../apps/desktop/src/browser-pane-policy.js';

const steps = desktopBrowserPolicy().oauth.maxSteps;

test('requests: https only · callback hosts required · steps clamped', () => {
  expect(parseOAuthRequest({ url: 'http://a.example/', callbackHosts: ['localhost'] }, { maxSteps: steps })).toEqual({ refused: 'the sign-in URL must be https' });
  expect(parseOAuthRequest({ url: 'https://a.example/', callbackHosts: [] }, { maxSteps: steps })).toMatchObject({ refused: expect.stringContaining('callbackHosts') });
  const ok = parseOAuthRequest({ url: 'https://a.example/', callbackHosts: ['localhost'], maxSteps: Number.MAX_SAFE_INTEGER }, { maxSteps: steps });
  expect('refused' in ok ? null : ok.maxSteps).toBe(40);
});

test('callback = http(s) on a callback host', () => {
  expect(isOAuthCallback('http://localhost:4000/cb?code=1', ['localhost'])).toBe(true);
  expect(isOAuthCallback('https://evil.example/cb', ['localhost'])).toBe(false);
  expect(isOAuthCallback('not a url', ['localhost'])).toBe(false);
});

test('next step: person first, chooser, consent, wait', () => {
  const base = { title: 't', text: '', buttons: [] as string[], accounts: [] as string[], chooser: false };
  const req = { account: 'me@x.com', approveButtons: ['Allow', 'Continue'], humanMarkers: ['Enter your password'] };
  expect(oauthNextStep({ ...base, text: 'Enter your password', buttons: ['Next'] }, req)).toEqual({ do: 'human', detail: 'Enter your password' });
  expect(oauthNextStep({ ...base, chooser: true, accounts: ['Me me@x.com'] }, req)).toEqual({ do: 'click', text: 'me@x.com', contains: true });
  expect(oauthNextStep({ ...base, chooser: true, accounts: ['A me@x.com', 'B me@x.com.au'] }, req)).toEqual({ do: 'ambiguous', detail: 'me@x.com' });
  expect(oauthNextStep({ ...base, buttons: ['Cancel', 'Continue', 'Allow'] }, req)).toEqual({ do: 'click', text: 'Allow', contains: false });
  expect(oauthNextStep({ ...base, buttons: ['Cancel'] }, req)).toEqual({ do: 'wait' });
});

test('buttons only on the provider hosts', () => {
  expect(onAutoHost('https://accounts.google.com/x', ['accounts.google.com'])).toBe(true);
  expect(onAutoHost('https://sub.accounts.google.com/x', ['accounts.google.com'])).toBe(true);
  expect(onAutoHost('https://evil.example/x', ['accounts.google.com'])).toBe(false);
  expect(onAutoHost('http://accounts.google.com/x', ['accounts.google.com'])).toBe(false);
  expect(onAutoHost('https://accounts.google.com/x', [])).toBe(false);
});
