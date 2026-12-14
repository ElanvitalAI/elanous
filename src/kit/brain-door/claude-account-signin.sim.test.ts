// REVIEW-CLAUDE-THIRD-1213 (12-13 P0 · 착지 6/h · 리뷰 FAIL 62): the door knew one host-wide '*' Claude sign-in per host and mapped
// it to `default` (~/.claude · weekly ~90 % · «unusable» 12-12) — every claude-acp review ran on the spent home and ended
// «no-verdict-line» in 5 s, while `third` (~/.claude-third · re-logged 12-13) had room and was never offered.
import { describe, expect, test } from 'bun:test';
import { appendFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BrainDoor } from './live.js';
import { probeHere, type ProbePorts } from './probe.js';

const NOW = Date.parse('2026-12-13T03:40:00Z');

function world() {
  const root = mkdtempSync(join(tmpdir(), 'claude-account-signin-'));
  const ledgerPath = join(root, 'resource-ledger.jsonl');
  const door = new BrainDoor({ ledgerPath, now: () => NOW, gradeSteps: () => [],
    append: fact => appendFileSync(ledgerPath, `${JSON.stringify(fact)}\n`),
    buildFacts: () => ({ usage: [], caps: {}, defaultCapPct: 95, pace: {}, routerUses: {}, routerRoutes: {} }) as never });
  return { door, policy: door.policy().policy! };
}
const ports = (accounts?: readonly string[], all: readonly string[] = ['default', 'third']): ProbePorts => ({
  detect: async () => [{ provider: 'claude', available: true, agent: { cli: 'claude', loggedIn: true } }],
  ping: async () => null, pingModel: () => null,
  ...(accounts ? { claudeAccounts: () => all.map(account => ({ account, loggedIn: accounts.includes(account) })) } : {}),
});

describe('REVIEW-CLAUDE-THIRD-1213 · per-account Claude sign-in ⊕ review pool', () => {
  test('RED shape (no per-account sign-in): the host-wide sign-in reads as `default` — the review pool [third] has no brain', async () => {
    const { door, policy } = world();
    await probeHere(door, policy, 'mshq', ports(), { ping: false, nowMs: NOW });
    expect(door.forHostRoute('mshq', 'claude-acp', door.status()).ok).toBe(true); // unrestricted → default (the 12-13 bug)
    const choice = door.forHostRoute('mshq', 'claude-acp', door.status(), false, ['third']);
    expect(choice.ok).toBe(false);
  });

  test('the HQ holds default ⊕ third logins → a claude-acp review thinks on third (never the spent default)', async () => {
    const { door, policy } = world();
    await probeHere(door, policy, 'mshq', ports(['default', 'third']), { ping: false, nowMs: NOW });
    const choice = door.forHostRoute('mshq', 'claude-acp', door.status(), false, ['third']);
    expect(choice.ok).toBe(true);
    expect(choice.ok && choice.account).toBe('third');
  });

  test('a host with only the default login stays out of the third-only pool (never borrows the HQ login)', async () => {
    const { door, policy } = world();
    await probeHere(door, policy, 'mshq', ports(['default', 'third']), { ping: false, nowMs: NOW });
    await probeHere(door, policy, 'msb1', ports(['default']), { ping: false, nowMs: NOW });
    expect(door.forHostRoute('msb1', 'claude-acp', door.status(), false, ['third']).ok).toBe(false);
  });

  test('third logs out → the next probe records «not signed in» and the review pool has no brain on that host', async () => {
    const { door, policy } = world();
    await probeHere(door, policy, 'mshq', ports(['default', 'third']), { ping: false, nowMs: NOW });
    expect(door.forHostRoute('mshq', 'claude-acp', door.status(), false, ['third']).ok).toBe(true);
    await probeHere(door, policy, 'mshq', ports(['default']), { ping: false, nowMs: NOW });
    expect(door.forHostRoute('mshq', 'claude-acp', door.status(), false, ['third']).ok).toBe(false);
  });

  test('an empty pool (unreadable policy in placement) offers no Claude brain — never an unrestricted default', async () => {
    const { door, policy } = world();
    await probeHere(door, policy, 'mshq', ports(['default', 'third']), { ping: false, nowMs: NOW });
    expect(door.forHostRoute('mshq', 'claude-acp', door.status(), false, []).ok).toBe(false);
  });

  test('an unreadable account table records nothing more', async () => {
    const { door, policy } = world();
    await probeHere(door, policy, 'mshq', { ...ports(), claudeAccounts: () => { throw new Error('policy unreadable'); } }, { ping: false, nowMs: NOW });
    expect(door.forHostRoute('mshq', 'claude-acp', door.status(), false, ['third']).ok).toBe(false);
  });
});
