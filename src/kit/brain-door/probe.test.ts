import { expect, test } from 'bun:test';
import { appendFileSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BrainDoor } from './live.js';
import { pingAndRecord, probeHere, type ProbePorts } from './probe.js';

test('agy silent sign-in failure becomes a host-scoped login block; a timeout stays distinct', async () => {
  const root = mkdtempSync(join(tmpdir(), 'agy-login-watch-'));
  const ledgerPath = join(root, 'resource-ledger.jsonl');
  const now = Date.parse('2026-12-08T00:00:00Z');
  const door = new BrainDoor({ ledgerPath, now: () => now,
    gradeSteps: () => [], append: fact => appendFileSync(ledgerPath, `${JSON.stringify(fact)}\n`),
    buildFacts: () => ({ usage: [], caps: {}, defaultCapPct: 95, pace: {}, routerUses: {}, routerRoutes: {} }) });
  const policy = door.policy().policy!;
  let error = 'agy: Silent sign-in failed';
  const ports: ProbePorts = {
    detect: async () => [{ provider: 'agy', available: true, agent: { cli: 'agy', loggedIn: null } }],
    ping: async () => error,
    pingModel: () => 'agy:synthetic',
  };
  const first = await probeHere(door, policy, 'host-a', ports, { ping: true, nowMs: now });
  expect(first.map(r => [r.provider, r.signedIn, r.ping, r.detail])).toEqual([
    ['agy', false, 'fail', 'agy: Silent sign-in failed'],
  ]);
  expect(door.status({ host: 'host-a' }).find(r => r.provider === 'agy')?.signedIn).toBe(false);
  expect(readFileSync(ledgerPath, 'utf8')).toContain('"signedIn":false');
  error = 'Antigravity is not signed in on this machine. To use it, run agy, then try again.'; // what our ACP client says (12-22, 12 probes unread)
  expect((await probeHere(door, policy, 'host-c', ports, { ping: true, nowMs: now }))[0]!.signedIn).toBe(false);
  error = 'ACP handshake timeout (60000ms)';
  const second = await probeHere(door, policy, 'host-b', ports, { ping: true, nowMs: now });
  expect(second.map(r => [r.signedIn, r.ping, r.detail])).toEqual([[null, 'fail', error]]);
  expect(door.status({ host: 'host-b' }).find(r => r.provider === 'agy')?.signedIn).toBeNull();
});

// minih 12-22: `claude auth status` said loggedIn true while every turn answered «session has expired»; each such status lifted the hold.
test.each([true, null])('an expired login the CLI calls %p stays held until a turn is answered', async loggedIn => {
  const root = mkdtempSync(join(tmpdir(), 'claude-expired-'));
  const ledgerPath = join(root, 'resource-ledger.jsonl');
  let now = Date.parse('2026-12-22T06:13:00Z');
  const door = new BrainDoor({ ledgerPath, now: () => now,
    gradeSteps: () => [], append: fact => appendFileSync(ledgerPath, `${JSON.stringify(fact)}\n`),
    buildFacts: () => ({ usage: [], caps: {}, defaultCapPct: 95, pace: {}, routerUses: {}, routerRoutes: {} }) });
  const policy = door.policy().policy!;
  let error: string | null = 'Claude Code is not signed in on this machine. To use it, run `claude` in a terminal and use /login, then try again.';
  let turns = 0;
  const ports: ProbePorts = {
    detect: async () => [{ provider: 'claude', available: true, agent: { cli: 'claude', loggedIn } }],
    ping: async () => { turns++; return error; },
    pingModel: () => 'claude:synthetic',
  };
  const probe = async (ping = true) => (await probeHere(door, policy, 'host-a', ports, { ping, nowMs: now }))[0]!;
  const held = () => door.status({ host: 'host-a' }).find(r => r.provider === 'claude')!.hold;
  expect(await probe()).toMatchObject({ signedIn: false, ping: 'fail' });
  expect(held()).not.toBeNull();
  now += 60_000;                                                   // the next probe comes while that failure is still fresh
  expect(await probe()).toMatchObject({ signedIn: false, ping: 'fail' });
  expect(turns).toBe(2);
  expect(held()).not.toBeNull();
  now += 60_000;
  expect((await probe(false)).signedIn).toBeNull();               // no turn asked = not known, never «signed in»
  expect(held()).not.toBeNull();
  error = 'timed out after 60s'; now += 60_000;                    // says nothing about the login: the refusal stands
  expect(await probe()).toMatchObject({ signedIn: null, ping: 'fail' });
  now += 60_000;
  expect(await probe()).toMatchObject({ signedIn: null, ping: 'fail' });
  expect(turns).toBe(4);
  expect(held()).not.toBeNull();
  error = null; now += 60_000;
  expect(await probe()).toMatchObject({ signedIn: true, ping: 'ok' });
  expect(held()).toBeNull();
});

test('pingAndRecord writes fresh ok, non-login fail, and login-fault signin facts', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ping-record-'));
  const ledgerPath = join(root, 'resource-ledger.jsonl');
  const now = Date.parse('2026-12-26T00:00:00Z');
  const door = new BrainDoor({ ledgerPath, now: () => now,
    gradeSteps: () => [], append: fact => appendFileSync(ledgerPath, `${JSON.stringify(fact)}\n`),
    buildFacts: () => ({ usage: [], caps: {}, defaultCapPct: 95, pace: {}, routerUses: {}, routerRoutes: {} }) });
  const policy = door.policy().policy!;

  expect(await pingAndRecord(door, policy, 'minih', 'agy', 'agy:gemini-4-hydrogen-high', async () => null, { nowMs: now })).toEqual({ ok: true, err: null, loginFault: false });
  expect(door.status({ host: 'minih' }).find(r => r.provider === 'agy')?.lastOkAt).toBe('2026-12-26T00:00:00.000Z');

  expect(await pingAndRecord(door, policy, 'minih-timeout', 'agy', 'agy:gemini-4-hydrogen-high', async () => 'ACP handshake timeout', { nowMs: now })).toEqual({ ok: false, err: 'ACP handshake timeout', loginFault: false });
  expect(door.status({ host: 'minih-timeout' }).find(r => r.provider === 'agy')?.signedIn).toBeNull();

  expect(await pingAndRecord(door, policy, 'minih-auth', 'agy', 'agy:gemini-4-hydrogen-high', async () => 'agy: Silent sign-in failed', { nowMs: now })).toEqual({ ok: false, err: 'agy: Silent sign-in failed', loginFault: true });
  expect(door.status({ host: 'minih-auth' }).find(r => r.provider === 'agy')?.signedIn).toBe(false);
});
