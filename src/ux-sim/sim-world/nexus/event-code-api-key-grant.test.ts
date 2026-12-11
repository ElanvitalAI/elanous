import { expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';
import { createMemberStore } from '../../../nexus/members/member-store.js';
import { LlmKeyError } from '../../../kit/compute-grant/llm-keys.js';
import { loadGrantPolicy } from '../../../kit/compute-grant/policy.js';

test('member event issuance scene records the unmeasured desktop journey', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'event-code-scene-'));
  try {
    for (const seed of [1, 2, 3]) {
      const summary = await runSimWorlds({ worldId: 'nexus', only: 'EVENT-CODE-API-KEY-GRANT', stateRoot,
        runId: `event-code-${seed}`, seed, engine: 'legacy',
        expectBaseFile: 'src/ux-sim/worlds/expect/nexus/event-code-api-key-grant.json', isolate: 'inline' });
      expect(summary.scenarios.map(row => [row.verdict, row.diffFirstLine])).toEqual([
        ['xfail', 'desktop redemption and provider configuration are unmeasured'],
      ]);
    }
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
}, 60_000);

const window = { startsAt: '2026-12-11T00:00:00Z', endsAt: '2026-12-12T00:00:00Z' };

test('event code provisions api key grant benefit and preserves default benefit', () => {
  const dir = mkdtempSync(join(tmpdir(), 'event-code-grant-'));
  const path = join(dir, 'members.sqlite');
  const store = createMemberStore({ path });
  try {
    store.provisionEventCode({ code: 'LECTURE', maxUses: Number.MAX_SAFE_INTEGER, ...window, benefitKind: 'api-key-grant' });
    store.provisionEventCode({ code: 'LEGACY', maxUses: Number.MAX_SAFE_INTEGER, ...window });
    expect(() => store.provisionEventCode({ code: 'LEGACY', maxUses: Number.MAX_SAFE_INTEGER, ...window, benefitKind: 'api-key-grant' })).toThrow('event code benefit cannot be changed');
    const db = new Database(path, { readonly: true });
    try {
      expect(db.query('SELECT benefit_kind FROM member_event_codes WHERE code = ?').get('LECTURE')).toEqual({ benefit_kind: 'api-key-grant' });
      expect(db.query('SELECT benefit_kind FROM member_event_codes WHERE code = ?').get('LEGACY')).toEqual({ benefit_kind: 'non-monetary' });
    } finally { db.close(); }
  } finally { store.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('grant redeem serializes issuance and does not record a refused mint', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'event-code-redeem-'));
  const path = join(dir, 'members.sqlite');
  const clock = () => Date.parse('2026-12-11T12:00:00Z');
  const store = createMemberStore({ path, now: clock });
  try {
    store.provisionEventCode({ code: 'LECTURE', maxUses: Number.MAX_SAFE_INTEGER, ...window, benefitKind: 'api-key-grant' });
    expect(store.validateCode('LECTURE', 'event', '2026-12-11T12:00:00.000Z')).toEqual({ valid: false, reason: 'invalid' });
    const member = store.register({ sub: 'learner', email: 'learner@example.test', emailVerified: true, name: 'Learner' }, { consents: { privacy: 'v1', terms: 'v1' } });
    const policy = loadGrantPolicy();
    let calls = 0;
    const issuer = { create: async () => { calls++; throw new LlmKeyError('refused', true); }, disable: async () => {} };
    expect(await store.redeemEventApiKey({ code: 'LECTURE', memberId: member.id, issuer, policy })).toEqual({ ok: false, reason: 'provider-error' });
    const db = new Database(path, { readonly: true });
    try { expect(db.query('SELECT count(*) AS n FROM member_event_uses WHERE code = ?').get('LECTURE')).toEqual({ n: 0 }); }
    finally { db.close(); }
    expect(calls).toBe(1);
    store.provisionEventCode({ code: 'UNKNOWN', maxUses: Number.MAX_SAFE_INTEGER, ...window, benefitKind: 'api-key-grant' });
    const lost = { create: async () => { throw new Error('connection lost'); }, disable: async () => {} };
    expect(await store.redeemEventApiKey({ code: 'UNKNOWN', memberId: member.id, issuer: lost, policy })).toEqual({ ok: false, reason: 'pending' });
    expect(await store.redeemEventApiKey({ code: 'UNKNOWN', memberId: member.id, issuer: lost, policy })).toEqual({ ok: false, reason: 'already-redeemed' });
    let finish!: (value: { hash: string; key: string }) => void;
    const success = { create: async () => { calls++; return await new Promise<{ hash: string; key: string }>(resolve => { finish = resolve; }); }, disable: async () => {} };
    const first = store.redeemEventApiKey({ code: 'LECTURE', memberId: member.id, issuer: success, policy });
    expect(await store.redeemEventApiKey({ code: 'LECTURE', memberId: member.id, issuer: success, policy })).toEqual({ ok: false, reason: 'already-redeemed' });
    finish({ hash: 'sim-hash', key: 'sim-secret' });
    expect(await first).toEqual({ ok: true, key: 'sim-secret', expiresAt: '2026-12-11T14:59:59.000Z' });
    expect(await store.redeemEventApiKey({ code: 'LECTURE', memberId: member.id, issuer: success, policy })).toEqual({ ok: false, reason: 'already-redeemed' });
    const after = new Database(path, { readonly: true });
    try { expect(after.query('SELECT count(*) AS n FROM member_event_uses WHERE code = ?').get('LECTURE')).toEqual({ n: 1 }); }
    finally { after.close(); }
  } finally { store.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('a key issued after the event closes is disabled and never recorded as a use', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'event-code-expiry-'));
  const path = join(dir, 'members.sqlite');
  let now = Date.parse('2026-12-11T12:00:00Z');
  const store = createMemberStore({ path, now: () => now });
  try {
    store.provisionEventCode({ code: 'LECTURE', maxUses: Number.MAX_SAFE_INTEGER, ...window, benefitKind: 'api-key-grant' });
    const member = store.register({ sub: 'expiry', email: 'expiry@example.test', emailVerified: true, name: 'Expiry' }, { consents: { privacy: 'v1', terms: 'v1' } });
    let finish!: (value: { hash: string; key: string }) => void;
    const disabled: string[] = [];
    const issuer = { create: async () => await new Promise<{ hash: string; key: string }>(resolve => { finish = resolve; }), disable: async (hash: string) => { disabled.push(hash); } };
    const redeem = store.redeemEventApiKey({ code: 'LECTURE', memberId: member.id, issuer, policy: loadGrantPolicy() });
    now = Date.parse('2026-12-12T00:00:00Z');
    finish({ hash: 'sim-expired-hash', key: 'sim-secret' });
    expect(await redeem).toEqual({ ok: false, reason: 'pending' });
    expect(disabled).toEqual(['sim-expired-hash']);
    const db = new Database(path, { readonly: true });
    try { expect(db.query('SELECT count(*) AS n FROM member_event_uses WHERE code = ?').get('LECTURE')).toEqual({ n: 0 }); }
    finally { db.close(); }
  } finally { store.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('legacy event code schema migrates without losing codes or uses', () => {
  const dir = mkdtempSync(join(tmpdir(), 'event-code-legacy-'));
  const path = join(dir, 'members.sqlite');
  const original = createMemberStore({ path });
  original.provisionEventCode({ code: 'LEGACY', maxUses: Number.MAX_SAFE_INTEGER, ...window });
  const member = original.register({ sub: 'legacy', email: 'legacy@example.test', emailVerified: true, name: 'Legacy' },
    { consents: { privacy: 'v1', terms: 'v1' }, eventCode: 'LEGACY' }, '2026-12-11T12:00:00.000Z');
  original.close();
  const db = new Database(path);
  const schema = (db.query("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'member_event_codes'").get() as { sql: string }).sql;
  db.exec('PRAGMA foreign_keys = OFF');
  db.exec(schema.replace('member_event_codes', 'legacy_codes').replace("IN ('non-monetary', 'api-key-grant')", "= 'non-monetary'"));
  db.exec(`INSERT INTO legacy_codes SELECT * FROM member_event_codes;
    DROP TABLE member_event_codes;
    ALTER TABLE legacy_codes RENAME TO member_event_codes;`);
  db.close();
  const store = createMemberStore({ path });
  try {
    store.provisionEventCode({ code: 'NEW', maxUses: Number.MAX_SAFE_INTEGER, ...window, benefitKind: 'api-key-grant' });
    const check = new Database(path, { readonly: true });
    try {
      expect(check.query('SELECT benefit_kind FROM member_event_codes WHERE code = ?').get('LEGACY')).toEqual({ benefit_kind: 'non-monetary' });
      expect(check.query('SELECT member_id FROM member_event_uses WHERE code = ?').get('LEGACY')).toEqual({ member_id: member.id });
      expect(check.query('PRAGMA foreign_key_check').all()).toEqual([]);
    } finally { check.close(); }
  } finally { store.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('reconcile lost mint disables the provider key before releasing its reservation', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'event-code-reconcile-'));
  let now = Date.parse('2026-12-11T12:00:00Z');
  const store = createMemberStore({ path: join(dir, 'members.sqlite'), now: () => now });
  try {
    store.provisionEventCode({ code: 'LECTURE', maxUses: 1, ...window, benefitKind: 'api-key-grant' });
    const member = store.register({ sub: 'recover', email: 'recover@example.test', emailVerified: true, name: 'Recover' }, { consents: { privacy: 'v1', terms: 'v1' } });
    let name = '';
    let failDisable = true;
    const issuer = {
      create: async (input: { name: string }) => { name = input.name; throw new Error('response lost'); },
      list: async () => [{ name, hash: 'sim-lost', disabled: false, limitUsd: 1, usageUsd: 0, expiresAt: null }],
      disable: async () => { if (failDisable) throw new Error('unavailable'); },
    };
    expect(await store.redeemEventApiKey({ code: 'LECTURE', memberId: member.id, issuer, policy: loadGrantPolicy() })).toEqual({ ok: false, reason: 'pending' });
    now = Date.parse('2026-12-12T00:00:00Z');
    expect(await store.reconcileEventApiKey({ code: 'LECTURE', memberId: member.id, issuer })).toEqual({ ok: false, reason: 'pending' });
    failDisable = false;
    expect(await store.reconcileEventApiKey({ code: 'LECTURE', memberId: member.id, issuer })).toEqual({ ok: true, status: 'released' });
  } finally { store.close(); rmSync(dir, { recursive: true, force: true }); }
});
