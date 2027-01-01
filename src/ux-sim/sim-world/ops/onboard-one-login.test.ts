import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';
import { assessFixture, categories, MemberOnboardingModel, runOnboardingDevice, syntheticProfile } from './onboard-one-login.js';

test('synthetic model gates restore on enrollment, consent, authorization and connectivity', () => {
  const m = new MemberOnboardingModel();
  expect(m.enroll('a', true)).toBe(false);
  m.signIn(); expect(m.enroll('a', false)).toBe(false);
  expect(m.enroll('a', true)).toBe(true);
  expect(m.restore('a')).toBe(false);
  expect(m.store('a', syntheticProfile)).toBe(true);
  expect(m.enroll('b', true)).toBe(true);
  expect(m.restore('b')).toBe(false);
  expect(m.approve('a', 'b')).toBe(true);
  expect(m.restore('b', false)).toBe(false);
  expect(m.snapshot('b').local).toEqual({});
  expect(m.restore('b')).toBe(true);
  expect(m.snapshot('b').local).toEqual(syntheticProfile);
  expect(m.converse('b')).toBe(true);
  expect(m.revoke('b')).toBe(true);
  expect(m.enroll('b', true)).toBe(false);
  expect(m.approve('a', 'b')).toBe(false);
  expect(m.restore('b')).toBe(false);
  expect(m.store('b', syntheticProfile)).toBe(false);
  expect(m.restore('a')).toBe(true);
  expect(JSON.stringify([m.events, m.serviceView()])).not.toContain(syntheticProfile.credential);
});

test('synthetic model requires a different approved device for approval', () => {
  const m = new MemberOnboardingModel();
  m.signIn();
  expect(m.enroll('owner', true)).toBe(true);
  expect(m.store('owner', syntheticProfile)).toBe(true);
  expect(m.enroll('pending', true)).toBe(true);
  expect(m.enroll('other-pending', true)).toBe(true);
  for (const approver of ['pending', 'other-pending', 'unknown']) {
    expect(m.approve(approver, 'pending')).toBe(false);
    expect(m.restore('pending')).toBe(false);
    expect(m.snapshot('pending').local).toEqual({});
  }
  expect(m.approve('owner', 'other-pending')).toBe(true);
  expect(m.revoke('other-pending')).toBe(true);
  expect(m.approve('other-pending', 'pending')).toBe(false);
  expect(m.restore('pending')).toBe(false);
  expect(m.approve('owner', 'pending')).toBe(true);
  expect(m.restore('pending')).toBe(true);
  expect(m.snapshot('pending').local).toEqual(syntheticProfile);
  expect(m.approve('owner', 'pending')).toBe(false);
  expect(m.approve('owner', 'other-pending')).toBe(false);
});

test('synthetic model isolates device-local state', () => {
  const m = new MemberOnboardingModel();
  m.signIn();
  expect(m.enroll('a', true)).toBe(true);
  expect(m.store('a', syntheticProfile)).toBe(true);
  expect(m.restore('a')).toBe(true);
  expect(m.converse('a')).toBe(true);
  expect(m.enroll('b', true)).toBe(true);
  expect(m.snapshot('b').local).toEqual({});
  expect(m.converse('b')).toBe(false);
  expect(m.restore('b')).toBe(false);
  expect(m.snapshot('b').local).toEqual({});
  expect(m.snapshot('a').local).toEqual(syntheticProfile);
  expect(m.approve('a', 'b')).toBe(true);
  expect(m.restore('b')).toBe(true);
  expect(m.snapshot('b').local).toEqual(syntheticProfile);
  expect(m.snapshot('a').local).toEqual(syntheticProfile);
  expect(m.revoke('b')).toBe(true);
  expect(m.restore('b')).toBe(false);
  // Revocation cannot erase previously copied local data.
  expect(m.snapshot('b').local).toEqual(syntheticProfile);
});

test('fixture assessment detects each omitted injected item without claiming consumer restoration', async () => {
  const full = await runOnboardingDevice('login');
  expect(assessFixture(full)).toEqual({ missing: [], ok: true });
  expect(full.injected.pluginCredentials).toBe('synthetic-plugin-credential');
  for (const category of categories) {
    const missing = await runOnboardingDevice('login', category);
    expect(assessFixture(missing)).toEqual({ missing: [category], ok: false });
    expect(missing.response).toBe('');
  }
  const skipped = await runOnboardingDevice('skip');
  expect(skipped.manualSteps).toEqual(['account-later', 'local-vault-continue']);
  expect(skipped.calls).not.toContain('secret backup restore --json');
  expect(skipped.appOpened).toBe(1);
}, 30000);

test('registered scene produces a verdict and observed events on both engines and multiple seeds', async () => {
  const root = mkdtempSync(join(tmpdir(), 'onboard-one-login-'));
  try {
    for (const seed of [1, 2, 3]) {
      const result = await runSimWorlds({ worldId: 'ops', only: 'ONBOARD-ONE-LOGIN', seed,
        engine: 'both', stateRoot: root, runId: `one-login-${seed}`, isolate: 'inline',
        expectBaseFile: 'src/ux-sim/worlds/expect/ops/onboard-one-login.json' });
      expect(result.ok).toBe(false);
      expect(result.scenarios.map(row => [row.engine, row.verdict])).toEqual([['legacy', 'regression'], ['graph', 'regression']]);
      for (const row of result.scenarios) {
        expect(row.diffFirstLine).toBe('production profile consumer and integrated first conversation are unmeasured');
        const events = readFileSync(join(row.dir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
        const login = events.find(e => e.kind === 'onboard-one-login.device').data;
        expect(login.injectedCategories).toEqual([...categories]);
        expect(login).toMatchObject({ accountStatus: 'done', appOpened: 1, restoreSeam: 'synthetic', independentFakeProviderProbe: 'response', consumerRestore: 'unmeasured', integratedChat: 'unmeasured' });
        expect(JSON.parse(login.promptScreens)).toEqual({ localVault: false, recovery: false, ai: false, fromSettings: false });
        expect(events.find(e => e.kind === 'onboard-one-login.skip-device').data).toMatchObject({ manualSteps: 'account-later,local-vault-continue', restoreCalls: 0, appOpened: 1 });
      }
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60000);
