import { expect, test } from 'bun:test';
import { appendFileSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BrainDoor } from './live.js';
import { probeHere, type ProbePorts } from './probe.js';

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
  error = 'ACP handshake timeout (60000ms)';
  const second = await probeHere(door, policy, 'host-b', ports, { ping: true, nowMs: now });
  expect(second.map(r => [r.signedIn, r.ping, r.detail])).toEqual([[null, 'fail', error]]);
  expect(door.status({ host: 'host-b' }).find(r => r.provider === 'agy')?.signedIn).toBeNull();
});
