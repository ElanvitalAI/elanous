import assert from 'node:assert/strict';
import { desktopPermissions, handlePermissionUrl, type PermissionView } from '../../../../apps/desktop/src/health-doctor.js';
import type { PermissionState } from '../../../../apps/desktop/src/os-permissions.js';
import type { SimWorldScenario } from '../types.js';

// RTCU-NATIVE-PERMISSIONS-MAC r1 core [mac-permission-first-request] ⊕ r1d must (AX false ≠ undecided):
// the first enable asks macOS only for a permission it can tell is undecided, opens Settings only for a known
// denial, and keeps an indistinguishable state unknown with no request path (fail closed). The fake macOS records
// every call in order, so «asked without evidence» or «opened Settings instead of asking» is a visible trace row.

const settingsPage = 'https://host-a/app/settings';
const micPane = 'x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone';
const axPane = 'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility';

interface Mac { microphone: string; trusted: boolean; answer: boolean; saved?: PermissionState }

function fakeMac(ctx: Parameters<SimWorldScenario['run']>[0], mac: Mac) {
  const trace: string[] = [];
  const views: PermissionView[] = [];
  const doctor = desktopPermissions({
    version: 'sim', load: () => mac.saved, save: state => { mac.saved = state; }, adHoc: () => false,
    open(url) {
      trace.push(`settings:${url}`);
      ctx.recorder.event('desktop.permissions.settings', { url });
    },
    log(rows) { ctx.recorder.event('desktop.doctor.permissions', rows); },
    desktopCapturer: { async getSources() { trace.push('request:screen'); return []; } },
    os: {
      getMediaAccessStatus(key) { return key === 'screen' ? 'granted' : mac.microphone; },
      isTrustedAccessibilityClient(prompt) {
        if (prompt) {
          trace.push('request:accessibility');
          ctx.recorder.event('desktop.permissions.request', { kind: 'accessibility' });
        }
        return mac.trusted;
      },
      async askForMediaAccess(kind) {
        trace.push(`request:${kind}`);
        ctx.recorder.event('desktop.permissions.request', { kind });
        mac.microphone = mac.answer ? 'granted' : 'denied';
        return mac.answer;
      },
    },
  });
  return {
    trace,
    async navigate(action: string) {
      const pending = handlePermissionUrl(`elanous://screen-command/${action}`, settingsPage, 'https://host-a', doctor,
        view => { views.push(view); ctx.recorder.event('desktop.permissions.onboarding', { action, rows: view.rows }); });
      assert.notEqual(pending, false);
      await pending;
      return views.at(-1);
    },
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'mac-permission-first-request',
  title: 'First enable: undecided → OS request · denied → its Settings pane · unknown → no request path',
  async run(ctx) {
    // 미결정 (sim): microphone reports not-determined → the OS prompt runs; the person allows → no Settings pane.
    // AX is trusted here, so it needs nothing.
    const undecided = fakeMac(ctx, { microphone: 'not-determined', trusted: true, answer: true });
    const asked = await undecided.navigate('enable');
    assert.deepEqual(undecided.trace, ['request:microphone']);
    assert.deepEqual(asked?.rows, { screen: 'granted', accessibility: 'granted', input: 'granted', microphone: 'granted' });
    await undecided.navigate('enable');
    assert.deepEqual(undecided.trace, ['request:microphone']);

    // 미결정 → 거절 (edge): the request still comes first, then only the microphone pane.
    const declined = fakeMac(ctx, { microphone: 'not-determined', trusted: true, answer: false });
    const refusedNow = await declined.navigate('enable');
    assert.deepEqual(declined.trace, ['request:microphone', `settings:${micPane}`]);
    assert.equal(refusedNow?.rows?.microphone, 'denied');

    // 거부 (edge): known denials — microphone denied, AX false after a prior grant (evidence) → Settings panes, no prompt.
    const denied = fakeMac(ctx, { microphone: 'denied', trusted: false, answer: true, saved: {
      version: 'sim', enabled: false, seen: false, axKnown: true, reset: [], pending: [],
      snapshot: { screen: 'granted', accessibility: 'granted', microphone: 'denied' },
    } });
    const known = await denied.navigate('enable');
    assert.equal(known?.rows?.accessibility, 'denied');
    assert.equal(known?.rows?.microphone, 'denied');
    assert.deepEqual(denied.trace, [`settings:${axPane}`, `settings:${micPane}`]);

    // 미확인 (edge): AX false with no prior grant and no prompt of ours cannot tell «never asked» from «refused» →
    // unknown, no AX prompt and no pane on enable; an explicit tap opens Settings only, still without a prompt.
    const unknown = fakeMac(ctx, { microphone: 'granted', trusted: false, answer: true });
    const unsure = await unknown.navigate('enable');
    assert.equal(unsure?.rows?.accessibility, 'unknown');
    assert.equal(unsure?.rows?.input, 'unknown');
    assert.deepEqual(unknown.trace, []);
    await unknown.navigate('accessibility');
    assert.deepEqual(unknown.trace, [`settings:${axPane}`]);
    return { ok: true };
  },
}];
