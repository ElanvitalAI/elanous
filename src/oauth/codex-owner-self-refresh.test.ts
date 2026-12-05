// CODEX-OWNER-SELF-REFRESH — the owner host refreshes its own selected account, then rotates; it never asks itself
// for a mirror. Expectations are independent literals (account names · reason codes · detail strings).
import { expect, test } from 'bun:test';
import { codexOwnerRecoveryDetail, codexOwnerRecoveryReasonOf, recoverCodexAuthOnOwner } from './codex-owner-self-refresh.js';
import { namedEntryWithoutCredential } from './codex-account-store.js';
import { ownerAccountOrder } from '../tui-client/next-auth-owner-recovery.js';
import { reconcileCodexTokensFromMirror } from './store.js';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

function fakeDeps(over: Partial<Parameters<typeof recoverCodexAuthOnOwner>[0]> & { usable?: string[] } = {}) {
  const calls: string[] = [];
  const usable = new Set(over.usable ?? []);
  const deps: Parameters<typeof recoverCodexAuthOnOwner>[0] = {
    selected: () => 'team',
    accounts: () => ['team', 'third', 'default'],
    refreshAccount: async (name) => { calls.push(`refresh:${name}`); return usable.has(`refresh:${name}`) ? { ok: true } : { ok: false, kind: 'refresh-failed' }; },
    loadAccount: async (name) => { calls.push(`load:${name}`); if (usable.has(name)) return { tokens: {} }; throw new Error('access lease expired'); },
    markUnusable: (name) => { calls.push(`unusable:${name}`); },
    ...over,
  };
  return { deps, calls };
}

test('the selected account is refreshed locally and used when the refresh works', async () => {
  const { deps, calls } = fakeDeps({ usable: ['refresh:team', 'team'] });
  expect(await recoverCodexAuthOnOwner(deps)).toEqual({ ok: true, account: 'team', via: 'refreshed' });
  expect(calls).toEqual(['refresh:team', 'load:team']);
});

test('a failed refresh marks the account unusable and falls back to the next usable account', async () => {
  const { deps, calls } = fakeDeps({ usable: ['third'] });
  expect(await recoverCodexAuthOnOwner(deps)).toEqual({ ok: true, account: 'third', via: 'fallback', from: 'team' });
  expect(calls).toEqual(['refresh:team', 'unusable:team', 'load:third']);
});

test('the default account is never refreshed here — it is re-adopted from its home', async () => {
  const { deps, calls } = fakeDeps({ selected: () => 'default', usable: ['default'] });
  expect(await recoverCodexAuthOnOwner(deps)).toEqual({ ok: true, account: 'default', via: 'refreshed' });
  expect(calls).toEqual(['load:default']);
});

test('every account failing returns name:reason for each, in order', async () => {
  const { deps } = fakeDeps({ usable: [] });
  expect(await recoverCodexAuthOnOwner(deps)).toEqual({ ok: false, detail: 'team:refresh-failed, third:expired, default:expired' });
});

test('no selected account still tries the route order', async () => {
  const { deps, calls } = fakeDeps({ selected: () => undefined, usable: ['default'] });
  expect(await recoverCodexAuthOnOwner(deps)).toEqual({ ok: true, account: 'default', via: 'fallback' });
  expect(calls).toEqual(['load:team', 'load:third', 'load:default']);
});

test('reason codes are a fixed set; names outside the account grammar are masked', () => {
  expect(codexOwnerRecoveryReasonOf('refresh-failed')).toBe('refresh-failed');
  expect(codexOwnerRecoveryReasonOf('secret-looking-kind')).toBe('other');
  expect(codexOwnerRecoveryReasonOf(new TypeError("undefined is not an object (evaluating 'state.tokens.expiresAt')"))).toBe('unusable');
  expect(codexOwnerRecoveryReasonOf(new Error('HTTP 401 Unauthorized'))).toBe('unauthorized');
  expect(codexOwnerRecoveryDetail([['team', 'expired'], ['bad name!', 'other']])).toBe('team:expired, ?:other');
  expect(codexOwnerRecoveryDetail([])).toBe('no-account');
});

test('route order: configured order first, then the store, then default — each once', () => {
  expect(ownerAccountOrder(['team', 'third', 'default'], ['third', 'b', 'team'])).toEqual(['team', 'third', 'default', 'b']);
  expect(ownerAccountOrder(undefined, ['team'])).toEqual(['team', 'default']);
  expect(ownerAccountOrder('team', [])).toEqual(['default']);
});

test('a named row with only codexHome has no credential; default and mirror rows are exempt', () => {
  expect(namedEntryWithoutCredential('openai-codex:b', { codexHome: '/tmp/x' } as never)).toBe(true);
  expect(namedEntryWithoutCredential('openai-codex:team', { tokens: { accessToken: 'a', refreshToken: 'r' } })).toBe(false);
  expect(namedEntryWithoutCredential('openai-codex', { codexHome: '/tmp/x' } as never)).toBe(false);
  expect(namedEntryWithoutCredential('openai-codex:third', { source: 'mirror' })).toBe(false);
  expect(namedEntryWithoutCredential('openai-codex:third', null)).toBe(false);
});

test('reconcile with a tokenless row adopts the home login instead of throwing', () => {
  const root = mkdtempSync(join(tmpdir(), 'codex-owner-reconcile-'));
  try {
    const home = join(root, 'home');
    mkdirSync(home, { recursive: true });
    // exp = 2100-01-01T00:00:00Z (4102444800 s) — a fixed future literal, not derived from product code.
    const access = `eyJhbGciOiJub25lIn0.${Buffer.from(JSON.stringify({ exp: 4102444800 })).toString('base64url')}.sig`;
    writeFileSync(join(home, 'auth.json'), JSON.stringify({ tokens: { access_token: access, refresh_token: 'r-home' } }));
    const row = { codexHome: home } as never;
    const adopted = reconcileCodexTokensFromMirror(row, join(root, 'auth.json'), join(home, 'auth.json'), 'openai-codex:b');
    expect(adopted?.tokens.refreshToken).toBe('r-home');
    expect(adopted?.tokens.expiresAt).toBe(4102444800000);
    expect(adopted?.codexHome).toBe(home);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
