import { expect, test } from 'bun:test';
import { createScreenEntryService } from './screen-entry.js';

test('the daemon rejects a site that was not named in the request', async () => {
  const service = createScreenEntryService({ scopeFor: async () => ({}) as never });
  const result = await service.prepare(
    { sessionId: 'test', isLocalDesktop: true, isOperator: true },
    { app: 'Editor', say: 'type "hello"', sites: ['https://other.example'] },
  );
  expect(result).toMatchObject({ ok: false, reason: 'invalid_sites' });
});

test('a web-to-sheet request cannot bypass the supported app check', async () => {
  let touched = false;
  const service = createScreenEntryService({
    scopeFor: async () => ({}) as never,
    browserAct: async () => { touched = true; return { ok: true }; },
  });
  const result = await service.prepare(
    { sessionId: 'test', isLocalDesktop: true, isOperator: true },
    { app: 'Editor', say: 'put the price from https://shop.example into the sheet', sites: ['https://shop.example'] },
  );
  expect(result).toMatchObject({ ok: false, reason: 'unsupported' });
  expect(touched).toBe(false);
});

test('the daemon refuses a web read when the list leaves the requested site out', async () => {
  let touched = false;
  const service = createScreenEntryService({
    scopeFor: async () => ({}) as never,
    browserAct: async () => { touched = true; return { ok: true }; },
  });
  const result = await service.prepare(
    { sessionId: 'test', isLocalDesktop: true, isOperator: true },
    { app: 'Editor', say: 'put the price from https://shop.example into the sheet', sites: [] },
  );
  expect(result).toMatchObject({ ok: false, reason: 'invalid_sites' });
  expect(touched).toBe(false);
});

test('an older page that sends no list gets the site of its own request, and the next check answers', async () => {
  const service = createScreenEntryService({ scopeFor: async () => ({}) as never, browserAct: async () => ({ ok: true }) });
  const result = await service.prepare(
    { sessionId: 'test', isLocalDesktop: true, isOperator: true },
    { app: 'Editor', say: 'put the price from https://shop.example into the sheet' },
  );
  expect(result).toMatchObject({ ok: false, reason: 'unsupported' });
});
