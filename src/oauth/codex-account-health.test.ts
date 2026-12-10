import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { writeAvailabilityState, writeQuotaSignal } from '../budget/codex-reset-credit-state.js';
import { getElanousConfigDirOverride, resetElanousConfigDir, setElanousConfigDir } from '../elanous-config-dir.js';
import { runSimWorldPackInProcess } from '../ux-sim/sim-world/kernel.js';
import {
  buildCodexSubscriptionDecision,
  codexHealthCredential,
  isCodexUnauthorized,
  readCodexSubscriptionDecision,
  recordCodexSubscriptionDecision,
  recordCodexUnauthorized,
} from './codex-account-health.js';
import { _setCodexAccountOutboundSenderForTesting, inspectCodexRotation, resolveCodexAccountForRun } from './codex-account-store.js';
import { loadTokens, saveTokens } from './store.js';

const REPO = resolve(import.meta.dir, '../..');
const PACK_ROOT = join(REPO, 'src/ux-sim/worlds');
const EXPECT_FILE = join(PACK_ROOT, 'expect/oauth/codex-subscription-decision.json');

test('a rejected grant is excluded until login replaces its refresh token', () => {
  const root = mkdtempSync(join(tmpdir(), 'codex-health-'));
  try {
    const store = join(root, 'auth.json');
    saveTokens('openai-codex:team', { accessToken: 'access', refreshToken: 'revoked-secret', expiresAt: null },
      { mirrorCodex: false }, store);
    recordCodexUnauthorized(store, 'openai-codex:team', 'revoked-secret');
    expect(isCodexUnauthorized(store, 'openai-codex:team', 'revoked-secret')).toBe(true);
    expect(isCodexUnauthorized(store, 'openai-codex:team', 'new-secret')).toBe(false);
    expect(isCodexUnauthorized(store, 'openai-codex:other', 'revoked-secret')).toBe(false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('an access-only mirror is identified by its access token without persisting token bytes', () => {
  const root = mkdtempSync(join(tmpdir(), 'codex-access-health-'));
  try {
    const store = join(root, 'auth.json');
    const first = codexHealthCredential({ refreshToken: '', accessToken: 'first-access-only' });
    saveTokens('openai-codex:team', { accessToken: first, refreshToken: '', expiresAt: null },
      { mirrorCodex: false }, store);
    recordCodexUnauthorized(store, 'openai-codex:team', first);
    expect(isCodexUnauthorized(store, 'openai-codex:team', first)).toBe(true);
    expect(isCodexUnauthorized(store, 'openai-codex:team', codexHealthCredential({ refreshToken: '', accessToken: 'replacement-access' }))).toBe(false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('late rejection from an old credential cannot overwrite the replacement rejection', () => {
  const root = mkdtempSync(join(tmpdir(), 'codex-late-health-'));
  try {
    const store = join(root, 'auth.json');
    const key = 'openai-codex:team';
    saveTokens(key, { accessToken: 'old-access', refreshToken: 'old-grant', expiresAt: null },
      { mirrorCodex: false }, store);
    recordCodexUnauthorized(store, key, 'old-grant');
    saveTokens(key, { accessToken: 'new-access', refreshToken: 'new-grant', expiresAt: null },
      { mirrorCodex: false }, store);
    recordCodexUnauthorized(store, key, 'new-grant');
    recordCodexUnauthorized(store, key, 'old-grant');
    expect(isCodexUnauthorized(store, key, 'new-grant')).toBe(true);
    expect(isCodexUnauthorized(store, key, 'old-grant')).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a default-root credential rejection is visible when rotation starts from the config root', () => {
  const root = mkdtempSync(join(tmpdir(), 'codex-health-roots-'));
  try {
    const configStore = join(root, 'config', 'auth.json');
    const defaultStore = join(root, 'default', 'auth.json');
    const key = 'openai-codex';
    const grant = 'default-root-grant';
    saveTokens(key, { accessToken: 'access', refreshToken: grant, expiresAt: null },
      { mirrorCodex: false }, defaultStore);
    recordCodexUnauthorized(defaultStore, key, grant);
    expect(isCodexUnauthorized(configStore, key, grant, defaultStore)).toBe(true);
    expect(isCodexUnauthorized(configStore, key, 'replacement', defaultStore)).toBe(false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('live Codex multi-account path yields a credential-free decision record separating operation from owner approval', () => {
  const root = mkdtempSync(join(tmpdir(), 'codex-decision-'));
  const prevConfig = getElanousConfigDirOverride();
  const prevState = process.env.ELANOUS_STATE_DIR;
  const prevSource = process.env.ELANOUS_STATE_DIR_SOURCE;
  try {
    process.env.ELANOUS_STATE_DIR = root;
    delete process.env.ELANOUS_STATE_DIR_SOURCE;
    setElanousConfigDir(root, 'programmatic');

    const storePath = join(root, 'auth.json');
    const homes: Record<string, string> = {};
    for (const name of ['default', 'team', 'third']) {
      homes[name] = join(root, name);
      mkdirSync(homes[name]!, { recursive: true });
      const key = name === 'default' ? 'openai-codex' : `openai-codex:${name}`;
      saveTokens(
        key,
        { accessToken: `secret-access-${name}`, refreshToken: `secret-refresh-${name}`, expiresAt: null },
        { mirrorCodex: false, codexHome: homes[name] },
        storePath,
      );
    }
    _setCodexAccountOutboundSenderForTesting(() => true);
    const zeroCredits = { balance: 0, hasCredits: false };
    writeAvailabilityState(0, homes.default);
    writeAvailabilityState(0, homes.team);
    writeQuotaSignal('usage_limit_reached', 100, homes.default, undefined, zeroCredits);
    writeQuotaSignal(undefined, 15, homes.team, undefined, zeroCredits);
    writeQuotaSignal('usage_limit_reached', 100, homes.third, undefined, zeroCredits);

    const env = { ELANOUS_CODEX_ACCOUNT: '', CODEX_HOME: homes.default } as unknown as NodeJS.ProcessEnv;
    const inspected = inspectCodexRotation(env, { storePath });
    const resolved = resolveCodexAccountForRun(env, { storePath });
    const stored = loadTokens(resolved.storeKey, storePath);
    const unauthorized = isCodexUnauthorized(storePath, resolved.storeKey, codexHealthCredential(stored?.tokens ?? {}), storePath);

    const record = buildCodexSubscriptionDecision({
      selectedAccount: resolved.name,
      selectionReason: inspected.reason,
      selectionSource: resolved.source,
      rotationEnabled: inspected.enabled,
      explicit: inspected.explicit,
      knownAccountCount: inspected.knownAccountCount,
      accountNames: [inspected.current.name, ...inspected.candidates.map(c => c.name)],
      unauthorized,
      recordedAt: '2026-12-09T00:00:00.000Z',
    });
    const savedPath = recordCodexSubscriptionDecision(storePath, record);
    const persisted = readCodexSubscriptionDecision(storePath);
    const rawJson = readFileSync(savedPath, 'utf8');

    expect(persisted).toEqual(record);
    expect(record.credentialFree).toBe(true);
    expect(record.observed).toEqual({
      path: 'codex-multi-account-rotation',
      liveOperational: true,
      billingPath: 'subscription-oauth',
      rotationEnabled: true,
      explicit: false,
      knownAccountCount: 3,
      accountNames: ['default', 'team', 'third'],
      selectedAccount: 'team',
      selectionReason: 'rotated',
      selectionSource: 'rotated',
      unauthorized: false,
    });
    expect(record.decision).toMatchObject({
      verdict: 'owner-approval-required',
      requiresOwnerApproval: true,
      approver: 'CROWN',
      action: 'confirm-keep-or-migrate-to-api-credits',
      applied: false,
    });
    for (const secret of ['secret-access-', 'secret-refresh-', 'accessToken', 'refreshToken', 'idToken']) {
      expect(rawJson).not.toContain(secret);
    }

    const singleKeep = buildCodexSubscriptionDecision({
      selectedAccount: 'default',
      selectionReason: 'explicit',
      selectionSource: 'env',
      rotationEnabled: false,
      explicit: true,
      knownAccountCount: 1,
      accountNames: ['default'],
      unauthorized: false,
      recordedAt: '2026-12-09T00:00:00.000Z',
    });
    expect(singleKeep.observed.liveOperational).toBe(true);
    expect(singleKeep.decision).toMatchObject({ verdict: 'keep', requiresOwnerApproval: false, approver: null, applied: true });

    const haltInvalid = buildCodexSubscriptionDecision({
      selectedAccount: 'team',
      selectionReason: 'rotated',
      selectionSource: 'rotated',
      rotationEnabled: true,
      explicit: false,
      knownAccountCount: 3,
      accountNames: ['default', 'team', 'third'],
      unauthorized: true,
      recordedAt: '2026-12-09T00:00:00.000Z',
    });
    expect(haltInvalid.observed.liveOperational).toBe(false);
    expect(haltInvalid.decision).toMatchObject({ verdict: 'halt', requiresOwnerApproval: true, approver: 'CROWN', applied: false });
  } finally {
    _setCodexAccountOutboundSenderForTesting(null);
    if (prevConfig === undefined) resetElanousConfigDir();
    else setElanousConfigDir(prevConfig, 'programmatic');
    if (prevState === undefined) delete process.env.ELANOUS_STATE_DIR;
    else process.env.ELANOUS_STATE_DIR = prevState;
    if (prevSource === undefined) delete process.env.ELANOUS_STATE_DIR_SOURCE;
    else process.env.ELANOUS_STATE_DIR_SOURCE = prevSource;
    rmSync(root, { recursive: true, force: true });
  }
});

for (const seed of [1, 2, 3, 4, 5]) { // 출처: SimWorld 5-seed both-engine conformance
  test(`sim scene oauth/CODEX-SUBSCRIPTION-DECISION seed ${seed} passes on both engines`, async () => {
    const runDir = mkdtempSync(join(tmpdir(), `sim-codex-decision-s${seed}-`));
    try {
      const out = await runSimWorldPackInProcess({
        world: 'oauth',
        packRoot: PACK_ROOT,
        only: 'CODEX-SUBSCRIPTION-DECISION',
        seed,
        engine: 'both',
        expectFile: EXPECT_FILE,
        expectBaseFile: null,
        runDir,
      });
      for (const row of out.rows) if (row.actual !== 'pass') throw new Error(JSON.stringify(row));
      expect(out.rows.map((r) => `${r.engine}:${r.actual}:${r.verdict}`)).toEqual([
        'legacy:pass:pass',
        'graph:pass:pass',
      ]);
    } finally {
      rmSync(runDir, { recursive: true, force: true });
    }
  });
}
