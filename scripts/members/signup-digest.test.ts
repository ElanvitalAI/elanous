// MEMBER-SIGNUP-DIGEST-1213 — scene: two signups → a two-row digest with no raw e-mail · zero → «새 가입 0» · the cursor only
// moves after a successful send · trigger cron = policy cron (one source).
import { afterEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createMemberStore } from '../../src/nexus/members/member-store.js';
import { collectSignups, emailDomain } from './signup-digest-collect.js';
import { loadSignupDigestPolicy, readCursor, renderSignupDigest, runSend } from './signup-digest.js';

const REPO = resolve(import.meta.dir, '..', '..');
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

function world() {
  const dir = mkdtempSync(join(tmpdir(), 'signup-digest-'));
  dirs.push(dir);
  const dbPath = join(dir, 'members.sqlite');
  const store = createMemberStore({ path: dbPath });
  store.provisionEventCode({ code: 'DIGEST1', maxUses: 100, startsAt: '2026-01-01T00:00:00Z', endsAt: '2099-01-01T00:00:00Z' }); // 출처: 내부 문서 `CONDUCTOR` (synthetic sign-up code fixture · not a policy bound)
  const consents = { privacy: 'v1', terms: 'v1' };
  const join_ = (sub: string, email: string, at: string, intent: Record<string, unknown> = {}) =>
    store.register({ sub, email, emailVerified: true, name: sub }, { consents, ...intent } as never, at);
  return { dir, dbPath, store, join: join_ };
}

const policy = { ...loadSignupDigestPolicy(), source: { ...loadSignupDigestPolicy().source, mode: 'local' as const } };

test('scene: two signups → digest with two rows · handle · KST time · source · e-mail domain only', async () => {
  const w = world();
  w.join('early', 'early.person@old.example', '2026-12-12T20:00:00.000Z');   // before the first 12 h window
  const a = w.join('alice', 'alice.secret@gmail.com', '2026-12-13T02:00:00.000Z');
  const b = w.join('bob', 'Bob.Private@Company.Example', '2026-12-13T05:10:00.000Z', { eventCode: 'DIGEST1' });
  expect(a.id).not.toBe(b.id);
  w.store.claimHandle(a.id, 'alice');
  const rows = collectSignups(w.dbPath, '2026-12-13T00:59:59Z', '2026-12-13T12:00:00Z');
  expect(rows.map((r) => [r.source, r.emailDomain])).toEqual([['direct', 'gmail.com'], ['code', 'company.example']]);
  const sent: Array<{ text: string; kind: string }> = [];
  w.store.close();
  const result = await runSend({ stateDir: join(w.dir, 'state'), db: w.dbPath, policy },
    { now: () => Date.parse('2026-12-13T12:00:00Z'), send: (text, kind) => { sent.push({ text, kind }); return true; } });
  expect(result.rows).toBe(2);
  expect(sent).toHaveLength(1);
  expect(sent[0]!.kind).toBe('op-report');
  const rowLines = sent[0]!.text.split('\n').filter((l) => l.startsWith('· '));
  expect(rowLines).toHaveLength(2);
  expect(rowLines[0]).toContain('alice');
  expect(rowLines[0]).toContain('12. 13. 11:00');   // 02:00Z = 11:00 KST
  expect(rowLines[0]).toContain('직접');
  expect(rowLines[1]).toContain('(핸들 미정)');
  expect(rowLines[0]).toContain('@gmail.com');
  expect(rowLines[1]).toContain('코드');
  expect(sent[0]!.text).toContain('새 가입 2');
  for (const raw of ['alice.secret', 'Bob.Private', 'bob.private', 'early.person']) expect(sent[0]!.text).not.toContain(raw);
  expect(readCursor(join(w.dir, 'state'))).toEqual({ lastUntil: '2026-12-13T12:00:00.000Z' });
});

test('next window starts at the cursor: nothing new → the one line «새 가입 0»', async () => {
  const w = world();
  w.join('alice', 'alice@gmail.com', '2026-12-13T02:00:00.000Z');
  w.store.close();
  const stateDir = join(w.dir, 'state');
  const sent: string[] = [];
  const send = (text: string) => { sent.push(text); return true; };
  await runSend({ stateDir, db: w.dbPath, policy }, { now: () => Date.parse('2026-12-13T12:00:00Z'), send });
  await runSend({ stateDir, db: w.dbPath, policy }, { now: () => Date.parse('2026-12-14T00:00:00Z'), send });
  expect(sent).toHaveLength(2);
  expect(sent[1]!.split('\n')).toHaveLength(1);
  expect(sent[1]).toContain('새 가입 0');
});

test('a failed FIRST send keeps the seeded start: the retry 12 h later still reports the first window · dry-run sends nothing', async () => {
  const w = world();
  w.join('alice', 'alice@gmail.com', '2026-12-13T02:00:00.000Z');   // inside the first window (00:00 → 12:00)
  w.store.close();
  const stateDir = join(w.dir, 'state');
  await expect(runSend({ stateDir, db: w.dbPath, policy }, { now: () => Date.parse('2026-12-13T12:00:00Z'), send: () => false })).rejects.toThrow(/cursor not advanced/);
  expect(readCursor(stateDir)).toEqual({ lastUntil: '2026-12-13T00:00:00.000Z' });   // the seeded first-window start
  let called = 0;
  const dry = await runSend({ stateDir, db: w.dbPath, dryRun: true, policy }, { now: () => Date.parse('2026-12-14T00:00:00Z'), send: () => { called++; return true; } });
  expect(called).toBe(0);
  expect(readCursor(stateDir)).toEqual({ lastUntil: '2026-12-13T00:00:00.000Z' });
  const sent: string[] = [];
  const retry = await runSend({ stateDir, db: w.dbPath, policy }, { now: () => Date.parse('2026-12-14T00:00:00Z'), send: (t) => { sent.push(t); return true; } });
  expect(dry.rows).toBe(1);
  expect(retry.rows).toBe(1);   // the 02:00Z signup of the failed first window is reported on the retry
  expect(sent[0]).toContain('새 가입 1');
});

test('boundary: a signup just after the cursor (…:00.500Z vs a …:00Z / …:00.000Z cursor) is reported exactly once', async () => {
  const w = world();
  w.join('edge', 'edge@gmail.com', '2026-12-13T12:00:00.500Z');
  w.store.close();
  expect(collectSignups(w.dbPath, '2026-12-13T00:00:00Z', '2026-12-13T12:00:00Z')).toHaveLength(0);
  expect(collectSignups(w.dbPath, '2026-12-13T12:00:00Z', '2026-12-14T00:00:00Z')).toHaveLength(1);
  const stateDir = join(w.dir, 'state');
  const counts: number[] = [];
  for (const at of ['2026-12-13T12:00:00.000Z', '2026-12-14T00:00:00.000Z']) {
    const r = await runSend({ stateDir, db: w.dbPath, policy }, { now: () => Date.parse(at), send: () => true });
    counts.push(r.rows);
  }
  expect(counts).toEqual([0, 1]);
});

test('policy source.mode decides the path: local reads source.db_path without --db', async () => {
  const w = world();
  w.join('alice', 'alice@gmail.com', '2026-12-13T02:00:00.000Z');
  w.store.close();
  const localPolicy = { ...policy, source: { ...policy.source, mode: 'local' as const, dbPath: w.dbPath } };
  const r = await runSend({ stateDir: join(w.dir, 'state'), policy: localPolicy, dryRun: true }, { now: () => Date.parse('2026-12-13T12:00:00Z') });
  expect(r.rows).toBe(1);
});

test('render caps rows and e-mail domain parsing never keeps the local part', () => {
  expect(emailDomain('x.y@Sub.Example.COM')).toBe('sub.example.com');
  expect(emailDomain('no-at-sign')).toBe('?');
  const rows = Array.from({ length: 5 }, (_, i) => ({ handle: `h${i}`, createdAt: '2026-12-13T02:00:00Z', source: 'direct' as const, emailDomain: 'gmail.com' }));
  const text = renderSignupDigest(rows, { since: '2026-12-13T00:00:00Z', until: '2026-12-13T12:00:00Z' }, 3);
  expect(text).toContain('외 2명');
  expect(text.split('\n').filter((l) => l.startsWith('· h'))).toHaveLength(3);
});

test('trigger = nexus Automations with the policy cron (one source) · runs the sender · no crontab', () => {
  const trigger = Bun.YAML.parse(readFileSync(join(REPO, 'graphs/triggers/member-signup-digest.yaml'), 'utf8')) as any;
  const p = loadSignupDigestPolicy();
  expect(trigger.loop.trigger.cron).toBe(p.cron);
  expect(p.cron).toBe('0 9,21 * * *');
  expect(trigger.loop.trigger.time_zone).toBe(p.timeZone);
  expect(p.timeZone).toBe('Asia/Seoul');
  expect(trigger.loop.owner).toBe('OP');
  expect(trigger.nodes[0].input.command).toContain('scripts/members/signup-digest.ts send');
  expect(trigger.nodes[0].input.command).toContain('gcp-auto-env.sh');
  expect(p.notifyKind).toBe('op-report');
});

test('aborts digest send and cursor update when cursor.json is corrupted or unreadable', async () => {
  const w = world();
  w.join('alice', 'alice@gmail.com', '2026-12-13T02:00:00.000Z');
  w.store.close();

  // 1. Missing cursor.json (ENOENT) is treated as first run
  expect(readCursor(join(w.dir, 'missing-state'))).toBeNull();

  // 2. Corrupted JSON in cursor.json aborts send and preserves cursor.json
  const corruptDir = join(w.dir, 'corrupt-state');
  mkdirSync(corruptDir, { recursive: true });
  const corruptPath = join(corruptDir, 'cursor.json');
  writeFileSync(corruptPath, '{corrupted-json');
  let sentCount = 0;
  await expect(runSend({ stateDir: corruptDir, db: w.dbPath, policy }, {
    now: () => Date.parse('2026-12-13T12:00:00Z'),
    send: () => { sentCount++; return true; },
  })).rejects.toThrow();
  expect(sentCount).toBe(0);
  expect(readFileSync(corruptPath, 'utf8')).toBe('{corrupted-json');

  // 3. Invalid cursor payload aborts send and preserves cursor.json
  const invalidDir = join(w.dir, 'invalid-state');
  mkdirSync(invalidDir, { recursive: true });
  const invalidPath = join(invalidDir, 'cursor.json');
  writeFileSync(invalidPath, JSON.stringify({ lastUntil: 'not-a-date' }));
  await expect(runSend({ stateDir: invalidDir, db: w.dbPath, policy }, {
    now: () => Date.parse('2026-12-13T12:00:00Z'),
    send: () => { sentCount++; return true; },
  })).rejects.toThrow(/cursor is invalid/);
  expect(sentCount).toBe(0);
  expect(readFileSync(invalidPath, 'utf8')).toBe(JSON.stringify({ lastUntil: 'not-a-date' }));

  // 4. Non-ENOENT read error (e.g. cursor.json is a directory -> EISDIR) aborts send and does not overwrite
  const unreadableDir = join(w.dir, 'unreadable-state');
  mkdirSync(join(unreadableDir, 'cursor.json'), { recursive: true });
  expect(() => readCursor(unreadableDir)).toThrow();
  await expect(runSend({ stateDir: unreadableDir, db: w.dbPath, policy }, {
    now: () => Date.parse('2026-12-13T12:00:00Z'),
    send: () => { sentCount++; return true; },
  })).rejects.toThrow();
  expect(sentCount).toBe(0);
});
