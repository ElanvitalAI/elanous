// REMOTE-CRED-MIRROR-FRESH — the pure judge and the probe parser (independent literals · rule 11 · no ssh).
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, test } from 'bun:test';
import { codexAccountTag, duplicateOwnerAccounts, judgeRemoteMirror, ownerAccountName, parseRemoteProbe, pushFreshCodexMirrors, REMOTE_MIRROR_PROBE_PY, type OwnerAccount, type RemoteAccount } from './remote-mirror.js';

const NOW = Date.parse('2026-11-30T00:00:00.000Z');
const HOUR = 3_600_000; // 출처: R-TST36 — ms per hour (a time unit, not a bound)
// 출처: #40916 — agent.yaml remote_cred_min_left_h 72 · remote_cred_lag_min 30 · remote_lease_renew_before_h 12 (the shipped policies restated as literals — rule 11)
const P = { minLeftH: 72, lagMin: 30, leaseRenewBeforeH: 12 };
const iso = (msFromNow: number) => new Date(NOW + msFromNow).toISOString();
const MIN = 60_000; // 출처: R-TST36 — ms per minute (a time unit, not a bound)
const LAST = iso(-4 * HOUR); // the owner's last refresh in these rows
// placeholder account names (the bare owner row is the mirror's `default`)
const A1 = 'acct-b'; const A2 = 'acct-c';
const owner: OwnerAccount[] = [
  { account: 'default', expiresAt: NOW + 200 * HOUR, lastRefresh: LAST, connected: true },
  { account: A1, expiresAt: NOW + 190 * HOUR, lastRefresh: LAST, connected: true },
  { account: A2, expiresAt: NOW + 190 * HOUR, lastRefresh: LAST, connected: true },
];
const acct = (account: string, o: Partial<RemoteAccount> = {}): RemoteAccount => ({ account, auth: true, config: true, expiresAt: owner.find(x => x.account === account)!.expiresAt, lastRefresh: LAST, mtimeMs: NOW, refresh: false, ...o });

describe('judgeRemoteMirror', () => {
  test('complete fresh mirror → ok', () => {
    const v = judgeRemoteMirror('h1', { accounts: [acct('default'), acct(A1), acct(A2)], leases: [] }, owner, NOW, P);
    expect([v.status, v.mirror, v.lease, v.why]).toEqual(['ok', 'ok', 'ok', '미러 3 계정 신선 · 최소 190h 남음']);
  });
  test('unreachable → not measured (normal for the check)', () => {
    expect(judgeRemoteMirror('h1', null, owner, NOW, P).status).toBe('unreachable');
  });
  test('an owner account without auth.json on the remote → partial', () => {
    const v = judgeRemoteMirror('h1', { accounts: [acct('default'), acct(A1), acct(A2, { auth: false, expiresAt: null })], leases: [] }, owner, NOW, P);
    expect([v.status, v.missing.join(','), v.why]).toEqual(['partial', 'acct-c', 'auth 없음 acct-c']);
  });
  test('auth without config.toml → config-missing (no push fixes it)', () => {
    const v = judgeRemoteMirror('h1', { accounts: [acct('default'), acct(A1), acct(A2, { config: false })], leases: [] }, owner, NOW, P);
    expect([v.status, v.why]).toEqual(['config-missing', 'config.toml 없음 acct-c']);
  });
  test('the owner refreshed after the last push (newer exp by > lag) → stale', () => {
    const v = judgeRemoteMirror('h1', { accounts: [acct('default', { expiresAt: NOW + 100 * HOUR }), acct(A1), acct(A2)], leases: [] }, owner, NOW, P);
    expect([v.status, v.stale.join(',')]).toEqual(['stale', 'default']);
  });
  test('the owner last_refresh newer than the mirror last_refresh by > lag → stale · inside the lag → ok', () => {
    const late = judgeRemoteMirror('h1', { accounts: [acct('default', { lastRefresh: iso(-4 * HOUR - 60 * MIN) }), acct(A1), acct(A2)], leases: [] }, owner, NOW, P);
    const near = judgeRemoteMirror('h1', { accounts: [acct('default', { lastRefresh: iso(-4 * HOUR - 15 * MIN) }), acct(A1), acct(A2)], leases: [] }, owner, NOW, P);
    expect([late.status, near.status]).toEqual(['stale', 'ok']);
  });
  test('a mirrored token under 72 h left → stale', () => {
    const o2 = owner.map(o => ({ ...o, expiresAt: NOW + 50 * HOUR }));
    const v = judgeRemoteMirror('h1', { accounts: ['default', A1, A2].map(a => acct(a, { expiresAt: NOW + 50 * HOUR })), leases: [] }, o2, NOW, P);
    expect([v.status, v.stale.join(','), v.minLeftH]).toEqual(['stale', 'default,acct-b,acct-c', 50]);
  });
  test('an account at the policy deadline requests a push and records per-account expiry', () => {
    const expiresAt = NOW + P.minLeftH * HOUR;
    const ownersAtDeadline = owner.map(entry => entry.account === A1 ? { ...entry, expiresAt } : entry);
    const verdict = judgeRemoteMirror('host-b', {
      accounts: [acct('default'), acct(A1, { expiresAt }), acct(A2, { expiresAt: null })],
      leases: [],
    }, ownersAtDeadline, NOW, P);
    expect(verdict.stale).toEqual(['acct-b', 'acct-c']);
    expect(verdict).toHaveProperty('accountExpiries', [
      { account: 'default', expiresAt: Date.parse('2026-12-08T08:00:00.000Z') },
      { account: 'acct-b', expiresAt: Date.parse('2026-12-03T00:00:00.000Z') },
      { account: 'acct-c', expiresAt: null },
    ]);
  });
  test('a rejected aggregate remains stale even when its CLI home is fresh', () => {
    const v = judgeRemoteMirror('host-b', {
      accounts: [acct('default'), acct(A1, { consumerExpiresAt: NOW }), acct(A2)], leases: [],
    }, owner, NOW, P);
    expect(v.status).toBe('stale');
    expect(v.expiryRejections).toEqual(['acct-b']);
    expect(v.accountExpiries).toContainEqual({ account: 'acct-b', expiresAt: NOW });
  });
  test('a disconnected owner account is not expected on the remote', () => {
    const o2 = owner.map(o => (o.account === A2 ? { ...o, connected: false } : o));
    expect(judgeRemoteMirror('h1', { accounts: [acct('default'), acct(A1)], leases: [] }, o2, NOW, P).status).toBe('ok');
  });
  test('leases: expired → dead (renew) · revoked → left alone · live under 12 h → dead · live over → ok', () => {
    const v = judgeRemoteMirror('h1', { accounts: [acct('default'), acct(A1), acct(A2)], leases: [
      { cacheName: 'xai_api_key', id: 'xai', state: 'expired', expiresAt: iso(-36 * HOUR) },
      { cacheName: 'kis_app_key', id: 'kis', state: 'revoked', expiresAt: iso(-200 * HOUR) },
      { cacheName: 'zai_api_key', id: 'zai', state: 'live', expiresAt: iso(5 * HOUR) },
      { cacheName: 'brave_api_key', id: 'brave', state: 'live', expiresAt: iso(48 * HOUR) },
    ] }, owner, NOW, P);
    expect([v.status, v.lease, v.deadLeases.join(','), v.why]).toEqual(['lease-dead', 'dead', 'XAI_API_KEY,ZAI_API_KEY', '만료·만료 임박 임대 XAI_API_KEY,ZAI_API_KEY']);
  });
  test('a partial mirror wins the row status over a dead lease (push first)', () => {
    const v = judgeRemoteMirror('h1', { accounts: [acct('default'), acct(A1)], leases: [{ cacheName: 'xai_api_key', id: 'xai', state: 'expired', expiresAt: null }] }, owner, NOW, P);
    expect([v.status, v.mirror, v.lease]).toEqual(['partial', 'partial', 'dead']);
  });
  test('a refresh token on a mirror is abnormal (single-owner rule) — the owner push normalizes it', () => {
    const v = judgeRemoteMirror('h1', { accounts: [acct('default', { refresh: true }), acct(A1), acct(A2)], leases: [] }, owner, NOW, P);
    expect([v.status, v.mirror, v.refreshLeak.join(','), v.why]).toEqual(['refresh-leak', 'refresh-leak', 'default', '⚠ refresh 토큰 있음 default']);
  });
  test('a partial mirror still wins over a refresh leak (push installs both)', () => {
    const v = judgeRemoteMirror('h1', { accounts: [acct('default', { refresh: true }), acct(A1)], leases: [] }, owner, NOW, P);
    expect([v.status, v.refreshLeak.join(',')]).toEqual(['partial', 'default']);
  });
});

describe('ownerAccountName', () => {
  test('owner store rows only', () => {
    expect(['openai-codex', `openai-codex:${A1}`, `openai-codex:${A2}`, `codex-home:${A1}:/x`, 'anthropic', 'openai-codex:../x'].map(ownerAccountName)).toEqual(['default', 'acct-b', 'acct-c', null, null, null]);
  });
});

describe('parseRemoteProbe', () => {
  test('the probe line → typed metadata · bad names and shapes dropped', () => {
    const line = JSON.stringify({ accounts: [{ account: A1, auth: true, config: false, expiresAt: 1, lastRefresh: 'x', mtimeMs: 2, refresh: false }, { account: '../evil', auth: true }],
      leases: [{ cacheName: 'xai_api_key', id: 'xai', state: 'expired', expiresAt: null }, { cacheName: 'Bad/Name', state: 'live' }, { cacheName: 'odd_key', state: 'weird' }] });
    expect(parseRemoteProbe(`noise\n${line}\n`)).toEqual({
      accounts: [{ account: 'acct-b', auth: true, config: false, expiresAt: 1, lastRefresh: 'x', mtimeMs: 2, refresh: false }],
      leases: [{ cacheName: 'xai_api_key', id: 'xai', state: 'expired', expiresAt: null }, { cacheName: 'odd_key', id: null, state: 'invalid', expiresAt: null }],
    });
  });
  test('not the probe → null (never «ok»)', () => {
    expect([parseRemoteProbe(''), parseRemoteProbe('{"accounts":1}'), parseRemoteProbe('Permission denied')]).toEqual([null, null, null]);
  });
  test('the remote script prints metadata keys only (no token field is ever emitted)', () => {
    expect(REMOTE_MIRROR_PROBE_PY.includes("print(json.dumps(out))")).toBe(true);
    expect(/print\([^)]*(access_token|refresh_token|tokens)/u.test(REMOTE_MIRROR_PROBE_PY)).toBe(false);
  });
});

describe('owner account distinct (OWNER-ACCOUNT-DISTINCT)', () => {
  const jwt = (claims: object) => `h.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.s`;
  const files: Record<string, string> = {
    '/h0/auth.json': JSON.stringify({ tokens: { account_id: 'acct-id-1', access_token: 'x' } }),
    '/h1/auth.json': JSON.stringify({ tokens: { access_token: jwt({ 'https://api.openai.com/auth': { chatgpt_account_id: 'acct-id-1' } }) } }),
    '/h2/auth.json': JSON.stringify({ tokens: { account_id: 'acct-id-2' } }),
    '/h3/auth.json': '{}',
  };
  const read = (p: string) => { const v = files[p]; if (v === undefined) throw new Error('ENOENT'); return v; };
  test('tag = 12-hex hash of the account id (field or JWT claim) · the id itself never comes back', () => {
    const t0 = codexAccountTag('/h0', read); const t1 = codexAccountTag('/h1/', read); const t2 = codexAccountTag('/h2', read);
    expect([/^[0-9a-f]{12}$/u.test(t0 ?? ''), t0 === t1, t0 === t2, codexAccountTag('/h3', read), codexAccountTag('/missing', read), (t0 ?? '').includes('acct')]).toEqual([true, true, false, null, null, false]);
  });
  test('duplicates grouped and sorted · unknown tags not compared', () => {
    expect(duplicateOwnerAccounts([{ account: 'default', tag: 'aa' }, { account: A2, tag: 'aa' }, { account: A1, tag: 'bb' }, { account: 'x', tag: null }, { account: 'y', tag: null }])).toEqual(['acct-c=default']);
    expect(duplicateOwnerAccounts([{ account: 'default', tag: 'aa' }, { account: A1, tag: 'bb' }])).toEqual([]);
  });
});

test('owner refreshes an expiring account once before delivery and only reports expiry metadata', async () => {
  const expiry = new Map([['team', NOW], ['third', NOW + 200 * HOUR]]);
  const calls: string[] = [];
  const root = mkdtempSync(join(tmpdir(), 'mirror-push-fixture-'));
  try {
    const receipt = await pushFreshCodexMirrors(['team', 'third'], {
      now: () => NOW, minLeftH: P.minLeftH, allowEmpty: false,
      read: account => ({
        elanousAuth: JSON.stringify({ providers: { 'openai-codex': { tokens: { expiresAt: expiry.get(account) } } } }),
        codexAuth: 'fixture', ghToken: '',
      }),
      refresh: async account => {
        calls.push(`refresh:${account}`);
        expiry.set(account, NOW + 200 * HOUR);
        return { ok: true, beforeH: 0, afterH: 200 };
      },
      isLeaseHolder: () => true,
      lockPath: account => join(root, account),
      deliver: rows => { calls.push(`push:${rows.map(row => row.account).join(',')}`); },
    });
    expect(calls).toEqual(['refresh:team', 'push:team,third']);
    expect(receipt).toEqual({ delivered: [
      { account: 'team', expiresAt: Date.parse('2026-12-08T08:00:00.000Z') },
      { account: 'third', expiresAt: Date.parse('2026-12-08T08:00:00.000Z') },
    ], skipped: [] });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('unreadable owner account is skipped without blocking a fresh account', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mirror-read-fail-'));
  const delivered: string[] = [];
  try {
    const receipt = await pushFreshCodexMirrors(['broken', 'team'], {
      now: () => NOW, minLeftH: P.minLeftH,
      read: account => {
        if (account === 'broken') throw new Error('fixture read failed');
        return { elanousAuth: JSON.stringify({ providers: { 'openai-codex': { tokens: { expiresAt: NOW + 200 * HOUR } } } }), codexAuth: 'fixture', ghToken: '' };
      },
      refresh: async () => { throw new Error('unexpected refresh'); },
      isLeaseHolder: () => true, lockPath: account => join(root, account),
      deliver: rows => { delivered.push(...rows.map(row => row.account)); },
    });
    expect(delivered).toEqual(['team']);
    expect(receipt.skipped).toEqual([{ account: 'broken', reason: 'credential-unavailable' }]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('delivery write failure propagates rather than returning a successful receipt', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mirror-write-fail-'));
  try {
    await expect(pushFreshCodexMirrors(['team'], {
      now: () => NOW, minLeftH: P.minLeftH,
      read: () => ({ elanousAuth: JSON.stringify({ providers: { 'openai-codex': { tokens: { expiresAt: NOW + 200 * HOUR } } } }), codexAuth: 'fixture', ghToken: '' }),
      refresh: async () => { throw new Error('unexpected refresh'); },
      isLeaseHolder: () => true, lockPath: account => join(root, account),
      deliver: () => { throw new Error('fixture hand write failed'); },
    })).rejects.toThrow('fixture hand write failed');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('delivery waits for an in-flight owner refresh', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mirror-refresh-order-'));
  let release!: () => void;
  let started!: () => void;
  const waiting = new Promise<void>(resolve => { release = resolve; });
  const refreshing = new Promise<void>(resolve => { started = resolve; });
  let expiresAt = NOW;
  const events: string[] = [];
  const mirror = join(root, 'mirror.json');
  const writeMirror = (value: string) => writeFileSync(mirror, JSON.stringify({ providers: { 'openai-codex:team': { authMode: 'chatgpt', tokens: { accessToken: value, refreshToken: '', refresh_token: '', expiresAt: Date.now() + HOUR } } } }));
  const child = () => Bun.spawnSync([process.execPath, '-e', `import { readCodexOwnerAccessMirror } from ${JSON.stringify(join(import.meta.dir, '../../oauth/codex-owner-mirror.ts'))}; console.log(readCodexOwnerAccessMirror('openai-codex:team', {path: process.env.FIXTURE_MIRROR}).tokens.accessToken)`], { env: { HOME: root, PATH: process.env.PATH, NODE_ENV: 'production', FIXTURE_MIRROR: mirror }, stdout: 'pipe', stderr: 'pipe' });
  writeMirror('fixture-old');
  try {
    const pending = pushFreshCodexMirrors(['team'], {
      now: () => NOW, minLeftH: P.minLeftH,
      read: () => ({ elanousAuth: JSON.stringify({ providers: { 'openai-codex': { tokens: { expiresAt } } } }), codexAuth: 'fixture', ghToken: '' }),
      refresh: async () => { events.push('refresh-start'); started(); await waiting; expiresAt = NOW + 200 * HOUR; events.push('refresh-done'); return { ok: true, beforeH: 0, afterH: 200 }; },
      isLeaseHolder: () => true, lockPath: account => join(root, account),
      deliver: () => { events.push('deliver'); writeMirror('fixture-new'); },
    });
    await refreshing;
    expect(events).toEqual(['refresh-start']);
    const during = child();
    expect(during.exitCode, during.stderr.toString()).toBe(0);
    expect(during.stdout.toString().trim()).toBe('fixture-old');
    release();
    await pending;
    expect(events).toEqual(['refresh-start', 'refresh-done', 'deliver']);
    const after = child();
    expect(after.exitCode).toBe(0);
    expect(after.stdout.toString().trim()).toBe('fixture-new');
  } finally { release(); rmSync(root, { recursive: true, force: true }); }
});

test('real hand filesystem write error is propagated', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mirror-hand-write-'));
  try {
    await expect(pushFreshCodexMirrors(['team'], {
      now: () => NOW, minLeftH: P.minLeftH,
      read: () => ({ elanousAuth: JSON.stringify({ providers: { 'openai-codex': { tokens: { expiresAt: NOW + 200 * HOUR } } } }), codexAuth: 'fixture', ghToken: '' }),
      refresh: async () => { throw new Error('unexpected refresh'); },
      isLeaseHolder: () => true, lockPath: account => join(root, account),
      deliver: () => { writeFileSync(root, 'fixture'); },
    })).rejects.toThrow();
  } finally { rmSync(root, { recursive: true, force: true }); }
});
