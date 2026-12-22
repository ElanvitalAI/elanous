import { liveWeeklyUsableAt } from './live.js';
import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bodyCommand, loadBodyLoginPolicy } from '../body-login/index.js';
import { loadClaudeHandsPolicy } from '../claude-hands/index.js';
import { acquireLockSync } from '../../storage/file-lock.js';
import { claudeFuelPath, liveClaudeAccounts, readFuel, saveFuel } from './claude-fuel.js';
import { loadReviewMixPolicy, pickClaudeAccount } from './index.js';

const now = 1_800_000_000_000;
const hands = { ...loadClaudeHandsPolicy(), accounts: { default: { hands: false, review: true, resetHint: null } } };
const policy = loadReviewMixPolicy();
test('switch discards old rejected overage, an unread identity uses nothing but keeps the cache, and probe throttle follows identity', () => {
  const root = mkdtempSync(join(tmpdir(), 'fuel-switch-'));
  try {
    let identity: { email: string; orgId: string } | null = { email: 'old@example.test', orgId: 'old-org' };
    let bad = true; let calls = 0;
    const deps = { stateRoot: root, loggedIn: () => true, identity: () => identity, door: null, probe: (account: string) => {
      calls++; return { account, at: now, status: bad ? 'rejected' : 'allowed', overage: bad, windows: { seven_day: { used: bad ? 0.99 : 0.2, resetsAt: now + 36000000, status: bad ? 'rejected' : 'allowed' } } };
    } };
    expect(liveClaudeAccounts(deps, policy, hands, now)[0]?.sample?.overage).toBe(true);
    expect(JSON.parse(readFileSync(claudeFuelPath(root), 'utf8')).default.identity).toEqual({ email: 'old@example.test', orgId: 'old-org' });
    identity = { email: 'new@example.test', orgId: 'new-org' }; bad = false;
    const next = liveClaudeAccounts(deps, policy, hands, now + 1);
    expect(next[0]?.sample?.overage).toBe(false);
    expect(next[0]?.sample?.windows.seven_day?.used).toBe(0.2);
    expect(pickClaudeAccount({ accounts: next, fuel: hands.fuel, maxAgeMin: hands.fuel.sampleMaxAgeMin, now }).account).toBe('default');
    expect(calls).toBe(2);
    identity = null;
    const unknown = liveClaudeAccounts(deps, policy, hands, now + 2);
    expect(unknown[0]?.sample).toBeNull();
    expect(unknown[0]?.unavailableReason).toContain('identity unavailable');
    // CLAUDE-REVIEW-LOGIN-READ: a service that cannot read the login must not wipe what the others measured
    expect(JSON.parse(readFileSync(claudeFuelPath(root), 'utf8')).default.windows.seven_day.used).toBe(0.2);
    identity = { email: 'new@example.test', orgId: 'new-org' };
    expect(liveClaudeAccounts(deps, policy, hands, now + 3)[0]?.sample?.windows.seven_day?.used).toBe(0.2);
    expect(calls).toBe(2);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('an identity read that fails after the probe keeps the file · a sample written meanwhile by another process survives', () => {
  const root = mkdtempSync(join(tmpdir(), 'fuel-race-'));
  try {
    const login = { email: 'fixture@example.test', orgId: 'org' }; const other = { email: 'other@example.test', orgId: 'org-2' };
    const both = { ...hands, accounts: { ...hands.accounts, third: { hands: false, review: true, resetHint: null } } };
    const sample = (account: string, used: number) => ({ account, at: now, status: 'allowed', overage: false, windows: { seven_day: { used, resetsAt: now + 36000000, status: 'allowed' } } });
    const file = () => JSON.parse(readFileSync(claudeFuelPath(root), 'utf8'));
    let reads = 0;
    // the first process measures only default; while it does, another one records third
    liveClaudeAccounts({ stateRoot: root, loggedIn: () => true, door: null, identity: (_h, isDefault) => (isDefault ? login : null),
      probe: account => { mkdirSync(join(root, 'review-mix'), { recursive: true }); writeFileSync(claudeFuelPath(root), JSON.stringify({ third: { ...sample('third', 0.4), identity: other } })); return sample(account, 0.2); } }, policy, both, now);
    expect(Object.keys(file()).sort()).toEqual(['default', 'third']);
    const later = now + policy.claudePool.probeMaxAgeMin * 60_000 + 1;
    const out = liveClaudeAccounts({ stateRoot: root, loggedIn: () => true, door: null, identity: () => (reads++ === 0 ? login : null), probe: account => sample(account, 0.3) }, policy, hands, later);
    expect(out[0]?.sample).toBeNull();
    expect(file().default.windows.seven_day.used).toBe(0.2);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('two processes that save different accounts at the same moment both stay', async () => {
  const root = mkdtempSync(join(tmpdir(), 'fuel-two-'));
  try {
    const path = claudeFuelPath(root); mkdirSync(join(root, 'review-mix'), { recursive: true });
    const s = (account: string) => ({ account, at: now, status: 'allowed', overage: false, windows: {} });
    // this process holds the file between its read and its write …
    const release = acquireLockSync(`${path}.lock`);
    const mine = { ...readFuel(path), default: s('default') };
    const child = Bun.spawn([process.execPath, '-e', `const { saveFuel } = await import(${JSON.stringify(join(import.meta.dir, 'claude-fuel.ts'))});
      console.log('go'); saveFuel(${JSON.stringify(path)}, {}, new Map([['third', ${JSON.stringify(s('third'))}]]));`], { stdout: 'pipe', stderr: 'inherit' });
    await child.stdout.getReader().read();
    await Bun.sleep(300);
    // … the other one saves inside that gap: it must wait
    writeFileSync(path, JSON.stringify(mine)); release();
    expect(await child.exited).toBe(0);
    expect(Object.keys(readFuel(path)).sort()).toEqual(['default', 'third']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a drop decided on an old login spares the new login another process saved meanwhile · an older sample never replaces a newer one', () => {
  const root = mkdtempSync(join(tmpdir(), 'fuel-drop-'));
  try {
    const path = claudeFuelPath(root); mkdirSync(join(root, 'review-mix'), { recursive: true });
    const old = { email: 'old@example.test', orgId: 'old' }; const fresh = { email: 'new@example.test', orgId: 'new' };
    const s = (at: number, used: number, identity: typeof old) => ({ account: 'default', at, status: 'allowed', overage: false, windows: { seven_day: { used, resetsAt: now + 36000000, status: 'allowed' } }, identity });
    writeFileSync(path, JSON.stringify({ default: s(now, 0.9, old) }));
    // this reading sees the old sample as another login's; while it probes in vain, another process records the new login
    liveClaudeAccounts({ stateRoot: root, loggedIn: () => true, door: null, identity: () => fresh,
      probe: () => { writeFileSync(path, JSON.stringify({ default: s(now + 5, 0.1, fresh) })); return null; } }, policy, hands, now + 1);
    expect(readFuel(path).default?.windows.seven_day?.used).toBe(0.1);
    saveFuel(path, {}, new Map([['default', s(now, 0.5, fresh)]]));
    expect(readFuel(path).default?.windows.seven_day?.used).toBe(0.1);
    // still the same old sample = dropped
    writeFileSync(path, JSON.stringify({ default: s(now, 0.9, old) }));
    liveClaudeAccounts({ stateRoot: root, loggedIn: () => true, door: null, identity: () => fresh, probe: () => null }, policy, hands, now + 2);
    expect(readFuel(path)).toEqual({});
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('the Claude CLI is found by its declared place, not by the service PATH', () => {
  const home = mkdtempSync(join(tmpdir(), 'claude-bin-'));
  try {
    const spec = loadBodyLoginPolicy().bodies.claude;
    expect(spec.binCandidates).toContain('~/.local/bin/claude');
    mkdirSync(join(home, '.local', 'bin'), { recursive: true }); writeFileSync(join(home, '.local', 'bin', 'claude'), '');
    expect(bodyCommand({ ...spec, binCandidates: ['~/.local/bin/claude'] }, home)).toBe(join(home, '.local', 'bin', 'claude'));
    expect(bodyCommand({ ...spec, binCandidates: ['~/no/claude'] }, home)).toBe('claude');
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('weekly placement rejects an org-only switch and missing identity even with a permissive fallback', () => {
  const root = mkdtempSync(join(tmpdir(), 'weekly-switch-'));
  try {
    const login = { email: 'fixture@example.test', orgId: 'initial' };
    const [first] = liveClaudeAccounts({ stateRoot: root, loggedIn: () => true, identity: () => login, door: null,
      probe: account => ({ account, at: now, status: 'allowed', overage: false,
        windows: { seven_day: { used: 0.2, resetsAt: now + 3600000, status: 'allowed' } } }) }, policy, loadClaudeHandsPolicy(), now);
    const usable = (identity: typeof login | null) => liveWeeklyUsableAt({
      stateRoot: root, claudeIdentity: () => identity, cached: () => 'unknown', accountCapPercent: () => 100,
      rows: () => [{ provider: 'claude', usedPercent: 0, status: 'ok' }],
    }, now, first!.account)(50, 'claude');
    expect(usable(login)).toBe(true);
    expect(usable({ ...login, orgId: 'replacement' })).toBe(false);
    expect(usable(null)).toBe(false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
