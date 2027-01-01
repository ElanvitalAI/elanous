import assert from 'node:assert/strict';
import type { SimWorldScenario, SimWorldDeviceDef } from '../types.js';
import { memberFirstWorld, waitForMemberView } from '../desktop/member-first.js';
import { testFakeLlmProvider } from '../../fake-llm.js';

// A deliberately synthetic model. These values are labels, not credentials or encryption.
export const categories = ['provider', 'model', 'credential', 'handle', 'relay', 'preferences', 'pluginCredentials'] as const;
type Category = typeof categories[number];
type Profile = Record<Category, string>;
type Event = { kind: string; data: Record<string, string | number | boolean> };
export const syntheticProfile: Profile = {
  provider: 'synthetic-provider', model: 'synthetic-model', credential: 'synthetic-credential',
  handle: 'synthetic-handle', relay: 'synthetic-relay', preferences: 'synthetic-preferences',
  pluginCredentials: 'synthetic-plugin-credential',
};

/** In-memory apparatus with explicit observable transitions; no production security claims. */
export class MemberOnboardingModel {
  readonly events: Event[] = [];
  private readonly devices = new Map<string, 'approved' | 'pending' | 'revoked'>();
  private readonly local = new Map<string, Partial<Profile>>();
  private readonly conversations = new Map<string, number>();
  private deviceLocal(device: string) {
    let local = this.local.get(device);
    if (!local) { local = {}; this.local.set(device, local); }
    return local;
  }
  private signedIn = false;
  private stored: Profile | undefined;
  private generation = 0;
  private emit(kind: string, data: Event['data'] = {}) { this.events.push({ kind, data }); }
  signIn() { this.signedIn = true; this.emit('sign-in', { member: 'synthetic-member' }); }
  enroll(device: string, consent: boolean) {
    if (!this.signedIn || !consent || this.devices.has(device)) { this.emit('enrollment-denied', { device }); return false; }
    const status = this.devices.size === 0 ? 'approved' : 'pending';
    this.devices.set(device, status); this.emit('enrolled', { device, status }); return true;
  }
  // Device IDs are synthetic labels, not authenticated identities.
  approve(approver: string, device: string) {
    if (!this.signedIn || approver === device || this.devices.get(approver) !== 'approved' || this.devices.get(device) !== 'pending') {
      this.emit('approval-denied', { approver, device }); return false;
    }
    this.devices.set(device, 'approved'); this.emit('approved', { approver, device }); return true;
  }
  store(device: string, profile: Profile) {
    if (this.devices.get(device) !== 'approved') { this.emit('store-denied', { device }); return false; }
    this.stored = { ...profile }; this.generation++; this.emit('stored', { device, generation: this.generation }); return true;
  }
  restore(device: string, online = true) {
    if (!online || !this.signedIn || this.devices.get(device) !== 'approved' || !this.stored) {
      this.emit('restore-denied', { device, online }); return false;
    }
    for (const category of categories) {
      this.deviceLocal(device)[category] = this.stored[category];
      this.emit('restored', { device, category });
    }
    return true;
  }
  revoke(device: string) {
    if (this.devices.get(device) !== 'approved') return false;
    this.devices.set(device, 'revoked'); this.generation++;
    this.emit('revoked', { device, generation: this.generation }); return true;
  }
  converse(device: string) {
    const local = this.local.get(device);
    const ready = categories.every(category => !!local?.[category]);
    if (ready) this.conversations.set(device, (this.conversations.get(device) ?? 0) + 1);
    this.emit('conversation', { device, ready }); return ready;
  }
  snapshot(device: string) {
    return { local: { ...this.local.get(device) }, conversations: this.conversations.get(device) ?? 0, generation: this.generation };
  }
  // A synthetic service view: the label models opacity; this does not implement encryption.
  serviceView() { return { blob: this.stored ? 'opaque-synthetic-envelope' : null, generation: this.generation }; }
}

// This device uses the desktop setup state machine and test seams. The profile copy is synthetic,
// not an implementation of the proposed member cloud profile API.
export async function runOnboardingDevice(mode: 'login' | 'skip', omit?: Category) {
  const w = memberFirstWorld({ signsIn: true });
  const calls: string[] = [];
  const injected: Partial<Profile> = {};
  let appOpened = 0;
  const cli = w.deps.run;
  w.deps.openApp = () => { appOpened++; };
  w.deps.run = async (bin, args, options) => {
    const command = args.join(' ');
    calls.push(command);
    if (command === 'secret backup status --json') return { code: 0, stdout: '{"ok":true,"remote":"present"}' };
    if (command === 'secret backup restore --json') {
      for (const category of categories) if (category !== omit) injected[category] = syntheticProfile[category];
      return { code: 0, stdout: JSON.stringify({ ok: true, count: Object.keys(injected).length }) };
    }
    return cli(bin, args, options);
  };
  const view = () => w.views.at(-1)!;
  try {
    const run = w.setup.start();
    await waitForMemberView(() => view()?.account?.phase === 'ask');
    w.setup.answerAccount(mode === 'login');
    const manualSteps: string[] = [];
    if (mode === 'skip') {
      manualSteps.push('account-later');
      await waitForMemberView(() => view()?.vault?.phase === 'create');
      manualSteps.push('local-vault-continue');
      w.setup.answerVault();
    }
    await run;
    const promptScreens = {
      localVault: w.views.some(v => !!v.vault),
      recovery: w.views.some(v => !!v.restore),
      ai: w.views.some(v => !!v.aiList || !!v.signIn),
      fromSettings: w.views.some(v => !!v.fromMenu),
    };
    // This provider call is a separate synthetic first-turn probe, not the desktop chat path.
    const response = mode === 'login' && categories.every(category => !!injected[category]) && appOpened
      ? (await Array.fromAsync(testFakeLlmProvider.chat([{ role: 'user', content: 'Hello' }]))).join('') : '';
    return { injected, calls, manualSteps, appOpened, promptScreens, response,
      accountStatus: view().steps.find(step => step.id === 'account')?.status,
      vaultStatus: view().steps.find(step => step.id === 'vault')?.status,
      vaultDetail: view().steps.find(step => step.id === 'vault')?.detail,
      openedMemberPages: w.opened.length };
  } finally { w.setup.dispose(); }
}

export function assessFixture(result: Awaited<ReturnType<typeof runOnboardingDevice>>) {
  const missing = categories.filter(category => result.injected[category] !== syntheticProfile[category]);
  return { missing, ok: missing.length === 0 && result.calls.includes('secret backup restore --json') &&
    result.accountStatus === 'done' && result.openedMemberPages === 1 && result.appOpened === 1 &&
    !Object.values(result.promptScreens).some(Boolean) && result.response.length > 0 };
}

export const simWorldDevices: readonly SimWorldDeviceDef[] = [{
  id: 'member-one-login-device', title: 'Desktop member setup with synthetic backup and fake provider',
  create: () => ({ run: runOnboardingDevice }),
}];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ONBOARD-ONE-LOGIN', title: 'Desktop setup with synthetic member restore seam and first-turn probe',
  devices: ['member-one-login-device'],
  async run(ctx) {
    const device = ctx.device<{ run: typeof runOnboardingDevice }>('member-one-login-device');
    const login = await device.run('login');
    const fixtureVerdict = assessFixture(login);
    ctx.recorder.event('onboard-one-login.device', { accountStatus: login.accountStatus ?? 'missing',
      vaultStatus: login.vaultStatus ?? 'missing', appOpened: login.appOpened,
      injectedCategories: categories.filter(category => !!login.injected[category]),
      restoreSeam: 'synthetic', promptScreens: JSON.stringify(login.promptScreens),
      independentFakeProviderProbe: login.response ? 'response' : 'missing', consumerRestore: 'unmeasured', integratedChat: 'unmeasured' });
    const skip = await device.run('skip');
    ctx.recorder.event('onboard-one-login.skip-device', { manualSteps: skip.manualSteps.join(','),
      accountStatus: skip.accountStatus ?? 'missing', vaultStatus: skip.vaultStatus ?? 'missing',
      restoreCalls: skip.calls.filter(call => call === 'secret backup restore --json').length, appOpened: skip.appOpened });
    assert.equal(fixtureVerdict.ok, true, `synthetic fixture failed: missing ${fixtureVerdict.missing.join(',')}`);
    assert.deepEqual(skip.manualSteps, ['account-later', 'local-vault-continue']);
    assert.equal(skip.accountStatus, 'skipped');
    assert.equal(skip.vaultStatus, 'done');
    assert.equal(skip.appOpened, 1);
    assert.equal(skip.calls.includes('secret backup restore --json'), false);
    const reason = 'production profile consumer and integrated first conversation are unmeasured';
    return { ok: false, diff: reason, reason };
  },
}];
