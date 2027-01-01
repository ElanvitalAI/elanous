import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from './sim-world/kernel.js';
import { claudeFuelPath, liveClaudeAccounts } from '../kit/review-mix/claude-fuel.js';
import { loadClaudeHandsPolicy } from '../kit/claude-hands/index.js';
import { loadReviewMixPolicy } from '../kit/review-mix/index.js';

const id = 'OPEN-FINDINGS-CLOSED-CLAUDE-ACCOUNT-SWITCH-LEDGER-SYNC';
const slug = 'open-findings-closed-claude-account-switch-ledger-sync';
test('the registered account-switch scene passes for two seeds', async () => {
  const pack = Bun.YAML.parse(readFileSync(`src/ux-sim/worlds/packs/supervisors/${slug}.yaml`, 'utf8'));
  expect(pack).toEqual({ schema: 1, world: 'supervisors', scenarios: [{ id, module: `src/ux-sim/sim-world/supervisors/${slug}.ts` }] });
  const table = JSON.parse(readFileSync(`src/ux-sim/worlds/expect/supervisors/${slug}.json`, 'utf8'));
  expect(table.entries[`supervisors/${id}`].expect).toBe('green');
  const root = mkdtempSync(join(tmpdir(), 'account-switch-proof-'));
  try {
    for (const seed of [1, 2]) {
      const result = await runSimWorlds({ worldId: 'supervisors', seed, engine: 'both', only: id, stateRoot: root, runId: `switch-${seed}`, expectBaseFile: null, isolate: 'inline' });
      expect(result.scenarios.map(row => [row.engine, row.verdict, row.observedReason])).toEqual([['legacy', 'pass', null], ['graph', 'pass', null]]);
      expect(result.ok).toBe(true);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120000);

test('a failed account switch removes rejected fuel and a later probe records the new identity', () => {
  const root = mkdtempSync(join(tmpdir(), 'account-switch-recovery-'));
  try {
    const now = 1_800_000_000_000;
    const hands = { ...loadClaudeHandsPolicy(), accounts: { default: { hands: false, review: true, resetHint: null } } };
    const policy = loadReviewMixPolicy();
    let identity = { email: 'old@example.test', orgId: 'old-org' };
    const deps = { stateRoot: root, loggedIn: () => true, loginBan: () => null, door: null, identity: () => identity };
    const old = liveClaudeAccounts({ ...deps, probe: account => ({ account, at: now, status: 'rejected', overage: true,
      windows: { seven_day: { used: 0.99, resetsAt: now + 3_600_000, status: 'rejected' } } }) }, policy, hands, now);
    expect(old[0]?.sample?.overage).toBe(true);
    identity = { email: 'new@example.test', orgId: 'new-org' };
    const failed = liveClaudeAccounts({ ...deps, probe: () => null }, policy, hands, now + 1);
    expect(failed[0]?.sample).toBeNull();
    expect(JSON.parse(readFileSync(claudeFuelPath(root), 'utf8')).default).toBeUndefined();
    const later = now + 86_400_000;
    const recovered = liveClaudeAccounts({ ...deps, probe: account => ({ account, at: later, status: 'allowed', overage: false,
      windows: { seven_day: { used: 0.2, resetsAt: later + 3_600_000, status: 'allowed' } } }) }, policy, hands, later);
    expect(recovered[0]?.sample?.overage).toBe(false);
    expect(JSON.parse(readFileSync(claudeFuelPath(root), 'utf8')).default.identity).toEqual({ email: 'new@example.test', orgId: 'new-org' });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('switching one home onto another account discards its old overage and counts the shared account once', () => {
  const root = mkdtempSync(join(tmpdir(), 'account-switch-alias-'));
  try {
    const now = 1_800_000_000_000;
    const hands = { ...loadClaudeHandsPolicy(), accounts: { default: { hands: false, review: true, resetHint: null }, other: { hands: false, review: true, resetHint: null } } };
    const policy = loadReviewMixPolicy();
    let switched = false;
    const calls: string[] = [];
    const deps = { stateRoot: root, loggedIn: () => true, loginBan: () => null, door: null,
      identity: (_home: string, isDefault: boolean) => isDefault && !switched
        ? { email: 'old@example.test', orgId: 'old-org' }
        : { email: 'new@example.test', orgId: 'new-org' },
      probe: (account: string) => {
        calls.push(account);
        const old = account === 'default' && !switched;
        return { account, at: now, status: old ? 'rejected' : 'allowed', overage: old,
          windows: { seven_day: { used: old ? 0.99 : 0.2, resetsAt: now + 3_600_000, status: old ? 'rejected' : 'allowed' } } };
      },
    };
    const before = liveClaudeAccounts(deps, policy, hands, now);
    expect(before.map(a => a.sample?.overage)).toEqual([true, false]);
    switched = true;
    const after = liveClaudeAccounts(deps, policy, hands, now + 1);
    expect(after.map(a => [a.account, a.sample?.overage ?? null, a.unavailableReason ?? null])).toEqual([
      ['default', false, null], ['other', null, 'same account as default'],
    ]);
    expect(JSON.parse(readFileSync(claudeFuelPath(root), 'utf8')).default.identity).toEqual({ email: 'new@example.test', orgId: 'new-org' });
    expect(calls).toEqual(['default', 'other', 'default']);
    const again = liveClaudeAccounts(deps, policy, hands, now + 2);
    expect(again.map(a => [a.sample?.overage ?? null, a.unavailableReason ?? null])).toEqual([[false, null], [null, 'same account as default']]);
    expect(calls).toEqual(['default', 'other', 'default']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('the same email in different organizations keeps both fuel samples', () => {
  const root = mkdtempSync(join(tmpdir(), 'account-org-proof-'));
  try {
    const now = 1_800_000_000_000;
    const hands = { ...loadClaudeHandsPolicy(), accounts: { default: { hands: false, review: true, resetHint: null }, other: { hands: false, review: true, resetHint: null } } };
    const accounts = liveClaudeAccounts({ stateRoot: root, loggedIn: () => true, loginBan: () => null, door: null,
      identity: (_home, isDefault) => ({ email: 'same@example.test', orgId: isDefault ? 'org-a' : 'org-b' }),
      probe: account => ({ account, at: now, status: 'allowed', overage: false,
        windows: { seven_day: { used: 0.2, resetsAt: now + 3_600_000, status: 'allowed' } } }),
    }, loadReviewMixPolicy(), hands, now);
    expect(accounts.map(account => [account.account, account.sample?.windows.seven_day?.used, account.unavailableReason ?? null])).toEqual([
      ['default', 0.2, null], ['other', 0.2, null],
    ]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
