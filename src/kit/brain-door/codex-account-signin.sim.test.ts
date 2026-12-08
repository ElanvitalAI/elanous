// REVIEW-TERRA-LOCAL-SLOT (12-09 00:3x P0 · 대표 «리뷰 문제 0순위»): the scene of the night it broke. codex default (joosung80@gmail)
// is spent until 12-10 07:37Z on every host; team (68 %) and third (19 %) were re-logged on the HQ (mshq) only. The door knew one
// host-wide '*' sign-in per host and mapped it to `default` — terra had «no brain» everywhere while two accounts had room.
import { describe, expect, test } from 'bun:test';
import { appendFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BrainDoor } from './live.js';
import { probeHere, type ProbePorts } from './probe.js';

const NOW = Date.parse('2026-12-08T15:30:00Z');
const RESET = Date.parse('2026-12-10T07:37:26Z');
const usage = [
  { provider: 'codex', account: 'default', status: 'ok', usedPercent: 100, resetsAt: RESET },
  { provider: 'codex', account: 'team', status: 'ok', usedPercent: 68, resetsAt: RESET },
  { provider: 'codex', account: 'third', status: 'ok', usedPercent: 19, resetsAt: RESET },
];

function world() {
  const root = mkdtempSync(join(tmpdir(), 'codex-account-signin-'));
  const ledgerPath = join(root, 'resource-ledger.jsonl');
  const door = new BrainDoor({ ledgerPath, now: () => NOW, gradeSteps: () => [],
    append: fact => appendFileSync(ledgerPath, `${JSON.stringify(fact)}\n`),
    buildFacts: () => ({ usage, caps: { 'codex:default': 100, 'codex:team': 100, 'codex:third': 100 }, defaultCapPct: 95, pace: {}, routerUses: {}, routerRoutes: {} }) as never });
  return { door, policy: door.policy().policy! };
}
const ports = (accounts?: readonly string[]): ProbePorts => ({
  detect: async () => [{ provider: 'openai-codex', available: true }],
  ping: async () => null, pingModel: () => null,
  ...(accounts ? { codexAccounts: () => accounts } : {}),
});

describe('REVIEW-TERRA-LOCAL-SLOT · per-account codex sign-in', () => {
  test('RED shape (no per-account sign-in): the host-wide sign-in reads as `default` — spent → terra refused on the HQ', async () => {
    const { door, policy } = world();
    await probeHere(door, policy, 'mshq', ports(), { ping: false, nowMs: NOW });
    const choice = door.forHostRoute('mshq', 'terra', door.status());
    expect(choice.ok).toBe(false);
    expect(choice.ok ? '' : choice.refused).toContain('codex:default');
  });

  test('the HQ holds team ⊕ third → terra thinks there on an account with room (never the spent default)', async () => {
    const { door, policy } = world();
    await probeHere(door, policy, 'mshq', ports(['default', 'team', 'third']), { ping: false, nowMs: NOW });
    const rows = door.status({ host: 'mshq' }).filter(r => r.provider === 'codex');
    expect(rows.filter(r => r.signedIn === true && r.factAccount === r.account).map(r => r.account).filter(a => a !== '*').sort()).toEqual(['default', 'team', 'third']);
    const choice = door.forHostRoute('mshq', 'terra', door.status());
    expect(choice.ok).toBe(true);
    expect(choice.ok && ['team', 'third'].includes(choice.account ?? '')).toBe(true);
  });

  test('a review host holding only the spent default stays refused (its sign-in never borrows the HQ accounts)', async () => {
    const { door, policy } = world();
    await probeHere(door, policy, 'mshq', ports(['default', 'team', 'third']), { ping: false, nowMs: NOW });
    await probeHere(door, policy, 'msb1', ports(['default']), { ping: false, nowMs: NOW });
    const choice = door.forHostRoute('msb1', 'terra', door.status());
    expect(choice.ok).toBe(false);
    expect(choice.ok ? '' : choice.refused).toContain('codex:default');
  });

  test('a store that cannot be read records nothing more (the host-wide sign-in stays as it was)', async () => {
    const { door, policy } = world();
    await probeHere(door, policy, 'mshq', { ...ports(), codexAccounts: () => { throw new Error('store locked'); } }, { ping: false, nowMs: NOW });
    expect(door.forHostRoute('mshq', 'terra', door.status()).ok).toBe(false);
  });
});
