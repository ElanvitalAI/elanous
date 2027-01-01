import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runBrowserAction } from './browser-contract-runtimes.js';

test('a profile read task visits once and answers from the page', async () => {
  const root = mkdtempSync(join(tmpdir(), 'aside-task-'));
  const requests: Array<Record<string, unknown>> = [];
  try {
    const out = await runBrowserAction({ act: async req => {
      requests.push(req as unknown as Record<string, unknown>);
      if (req.action !== 'visit') return { ok: false, code: 'missing-feature', output: 'Aside cannot snapshot' };
      return { ok: true, body: 'aside', text: 'Outstanding balance: 37 credits', session: { passwordFields: 0 }, signIn: { needed: false }, url: 'https://shop.example/account' };
    } }, { action: 'read-snapshot', profile: 'shop', owner: 'member' }, { goal: 'What is my balance?', url: 'https://shop.example/account', asideProfile: 'chosen' }, {
      unavailable: async () => null,
      answer: async (_route, messages) => JSON.parse(String(messages[1]!.content)).snapshot.includes('37 credits') ? '37 credits' : 'not found',
    }, () => root);
    expect(out.ok).toBe(true);
    expect(out.output).toBe('37 credits');
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ action: 'visit', profile: 'shop', owner: 'member', args: { url: 'https://shop.example/account', asideProfile: 'chosen' } });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('profile page evaluation and form drafting each use a single visit', async () => {
  const root = mkdtempSync(join(tmpdir(), 'aside-model-'));
  try {
    for (const action of ['judge-page', 'draft-form']) {
      const requests: string[] = [];
      const out = await runBrowserAction({ act: async req => {
        requests.push(req.action);
        return req.action === 'visit'
          ? { ok: true, body: 'aside', text: 'Balance: 37 credits', signIn: { needed: false }, session: { passwordFields: 0 } }
          : { ok: false, code: 'missing-feature', output: 'Aside cannot snapshot' };
      } }, { action, profile: 'shop', owner: 'member' }, { goal: 'Review the balance', url: 'https://shop.example/account' }, {
        unavailable: async () => null,
        answer: async (_route, messages) => JSON.parse(String(messages[1]!.content)).snapshot === 'Balance: 37 credits' ? '37 credits' : 'not found',
      }, () => root);
      expect(out.ok).toBe(true);
      expect(out.output).toBe('37 credits');
      expect(requests).toEqual(['visit']);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('profile tasks fail closed on login walls, unknown sign-in, empty pages and failed reads', async () => {
  const root = mkdtempSync(join(tmpdir(), 'aside-failure-'));
  try {
    for (const [page, code] of [
      [{ ok: true, body: 'aside', text: 'Sign in', signIn: { needed: true }, session: { passwordFields: 1 } }, 'login-required'],
      [{ ok: true, body: 'aside', text: 'old cached view', signIn: { needed: false }, session: {} }, 'sign-in-unknown'],
      [{ ok: true, body: 'aside', text: ' ', signIn: { needed: false }, session: { passwordFields: 0 } }, 'snapshot-missing'],
      [{ ok: false, code: 'timeout', output: 'timed out' }, 'timeout'],
    ] as const) {
      let answered = false;
      const out = await runBrowserAction({ act: async () => page }, { action: 'read-snapshot', profile: 'shop' }, { goal: 'Balance?', url: 'https://shop.example/' }, {
        unavailable: async () => null,
        answer: async () => { answered = true; return 'incorrect'; },
      }, () => root);
      expect(out.ok).toBe(false);
      expect(out.code).toBe(code);
      expect(answered).toBe(false);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});
