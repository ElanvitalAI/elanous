// REMOTE-CODEX-ACCOUNT-ROWS (12-09 21:3x P0): msb1 ⊕ minim5 carried only the host-wide `*` codex sign-in, read as `default`
// (100 % until 12-10 07:37Z) — every remote terra review was refused «no brain … codex:default» while both hosts held a LIVE
// `third` lease (25 %) and a real `eln llm` turn there answered OK. terra reviews were stuck on the HQ's 2 local slots.
import { describe, expect, test } from 'bun:test';
import { appendFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BrainDoor, liveLeaseAccount } from './live.js';
import { probeHere, type ProbePorts } from './probe.js';

const NOW = Date.parse('2026-12-09T12:30:00Z');
const RESET = Date.parse('2026-12-10T07:37:26Z');
const usage = [
  { provider: 'codex', account: 'default', status: 'ok', usedPercent: 100, resetsAt: RESET },
  { provider: 'codex', account: 'team', status: 'ok', usedPercent: 76, resetsAt: RESET },
  { provider: 'codex', account: 'third', status: 'ok', usedPercent: 25, resetsAt: RESET },
];
// 출처: `eln secret oauth-lease list` 12-09 21:3x KST (ids shortened)
const leases = [
  { provider: 'codex', account: 'third', target: { kind: 'host', host: 'msb1' }, issuedAt: NOW - 3_600_000, expiresAt: NOW + 3_600_000 },
  { provider: 'codex', account: 'third', target: { kind: 'host', host: 'minim5' }, issuedAt: NOW - 7_200_000, expiresAt: NOW - 60_000 },
  { provider: 'codex', account: 'default', target: { kind: 'host', host: 'minih' }, issuedAt: NOW - 60_000, expiresAt: NOW + 3_600_000, revokedAt: NOW - 1_000 },
];

function world(withLeases: boolean) {
  const root = mkdtempSync(join(tmpdir(), 'remote-codex-lease-'));
  const ledgerPath = join(root, 'resource-ledger.jsonl');
  const door = new BrainDoor({ ledgerPath, now: () => NOW, gradeSteps: () => [],
    append: fact => appendFileSync(ledgerPath, `${JSON.stringify(fact)}\n`),
    buildFacts: () => ({ usage, caps: { 'codex:default': 100, 'codex:team': 100, 'codex:third': 100 }, defaultCapPct: 95, pace: {}, routerUses: {}, routerRoutes: {} }) as never,
    ...(withLeases ? { leasedAccount: (host: string, provider: string, nowMs: number) => liveLeaseAccount(leases, host, provider, nowMs) } : {}) });
  return { door, policy: door.policy().policy! };
}
const ports: ProbePorts = { detect: async () => [{ provider: 'openai-codex', available: true }], ping: async () => null, pingModel: () => null };

describe('REMOTE-CODEX-ACCOUNT-ROWS', () => {
  test('liveLeaseAccount: newest live host lease · expired / revoked / other host = null', () => {
    expect(liveLeaseAccount(leases, 'msb1', 'codex', NOW)).toBe('third');
    expect(liveLeaseAccount(leases, 'minim5', 'codex', NOW)).toBeNull();
    expect(liveLeaseAccount(leases, 'minih', 'codex', NOW)).toBeNull();
    expect(liveLeaseAccount(leases, 'gcp1', 'codex', NOW)).toBeNull();
  });
  test('sim: a remote host whose live lease is third opens a terra slot on third · without the lease it stays refused on default', async () => {
    for (const withLeases of [true, false]) {
      const { door, policy } = world(withLeases);
      await probeHere(door, policy, 'msb1', ports, { ping: false, nowMs: NOW });
      const choice = door.forHostRoute('msb1', 'terra', door.status());
      if (withLeases) { expect(choice.ok).toBe(true); expect(choice.ok ? choice.account : null).toBe('third'); }
      else { expect(choice.ok).toBe(false); expect(choice.ok ? '' : choice.refused).toContain('codex:default'); }
    }
  });
  test('sim: an expired lease does not borrow an account — minim5 stays on default (refused)', async () => {
    const { door, policy } = world(true);
    await probeHere(door, policy, 'minim5', ports, { ping: false, nowMs: NOW });
    expect(door.forHostRoute('minim5', 'terra', door.status()).ok).toBe(false);
  });
});
