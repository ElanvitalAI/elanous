import assert from 'node:assert/strict';
import { desktopPermissions, handlePermissionUrl, type PermissionView } from '../../../../apps/desktop/src/health-doctor.js';
import { isAdHocSignature, type PermissionState } from '../../../../apps/desktop/src/os-permissions.js';
import { requestScreenCommand } from '../../../../apps/pwa/src/lib/screen-command.js';
import type { ScreenCommandView } from '../../../../apps/pwa/src/lib/screen-command-view.js';
import type { SimWorldScenario } from '../types.js';

// The PWA card declares its own copy of the view (its static build cannot import health-doctor.ts).
// Both directions must type-check, so a field change on either side fails the root type check.
const pwaViewMatchesDesktop: [ScreenCommandView, PermissionView] = [{} as PermissionView, {} as ScreenCommandView];
void pwaViewMatchesDesktop;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RTCU-NATIVE-PERMISSIONS-MAC',
  title: 'Screen command onboarding and macOS permission diagnostics',
  async run(ctx) {
    let saved: PermissionState | undefined;
    let screen = 'denied';
    let microphone = 'not-determined';
    let trusted = false;
    let probed = false;
    const opened: string[] = [];
    const calls: string[] = [];
    const views: PermissionView[] = [];
    const diagnostics: unknown[] = [];
    function requested(kind: string) {
      calls.push(kind);
      ctx.recorder.event('desktop.permissions.request', { kind });
    }
    const boot = (version: string, allowMicrophone = true) => desktopPermissions({
      version, load: () => saved, save: state => { saved = state; },
      adHoc: () => isAdHocSignature('Signature=adhoc\n'),
      open(url) {
        opened.push(url);
        ctx.recorder.event('desktop.permissions.settings', { url });
      },
      log(rows) {
        diagnostics.push(rows);
        ctx.recorder.event('desktop.doctor.permissions', rows);
      },
      desktopCapturer: {
        async getSources(options) {
          assert.deepEqual(options, { types: ['screen'] });
          requested('screen');
          throw new Error('capture unavailable');
        },
      },
      os: {
        getMediaAccessStatus(key) {
          probed = true;
          if (screen === 'error' && key === 'screen') throw new Error('unavailable');
          return key === 'screen' ? screen : microphone;
        },
        isTrustedAccessibilityClient(prompt) {
          if (prompt) { requested('accessibility'); trusted = true; }
          return trusted;
        },
        async askForMediaAccess(kind) {
          requested(kind);
          if (!allowMicrophone) return false;
          microphone = 'granted';
          return true;
        },
      },
    });
    let app = boot('before');
    const base = 'https://host-a';
    async function visit(action: string, source = base + '/app/settings') {
      let pending: Promise<void> | false = false;
      requestScreenCommand(action, {
        open(url, target) {
          assert.equal(target, '_blank');
          pending = handlePermissionUrl(String(url), source, base, app, view => {
            views.push(view);
            ctx.recorder.event('desktop.permissions.onboarding', { action, card: view.card, failed: view.failed, rows: view.rows });
          });
          return null;
        },
      });
      assert.ok(pending);
      await pending;
      return views.at(-1)!;
    }
    app.check('startup');
    await visit('enable', 'https://host-b/app/settings');
    await visit('enable', base + '/app/chat');
    assert.equal(views.length, 0);
    assert.deepEqual((await visit('status')).card, []);
    assert.equal(probed, false);
    const first = await visit('enable');
    assert.equal(first.adHoc, true);
    assert.deepEqual(first.card, ['screen', 'accessibility', 'microphone']);
    // AX trust false with no prior grant or prompt is unknown (fail closed): no AX prompt is chosen.
    assert.deepEqual(calls, ['microphone']);
    assert.deepEqual(first.rows, { screen: 'denied', input: 'unknown', accessibility: 'unknown', microphone: 'granted' });
    assert.deepEqual(diagnostics.at(-1), first.rows);
    await visit('constructor');
    assert.deepEqual(opened, ['x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture']);
    assert.deepEqual((await visit('status')).card, []);
    screen = 'error';
    assert.equal((await visit('status')).rows?.screen, 'unknown');
    screen = 'granted';
    assert.equal((await visit('status')).rows?.screen, 'granted');
    microphone = 'not-determined';
    app = boot('after');
    app.check('startup');
    app.check('doctor');
    assert.deepEqual(diagnostics.at(-1), { screen: 'granted', accessibility: 'unknown', input: 'unknown',
      microphone: 'not-determined', 'permission-reset-after-update': ['microphone'] });
    assert.deepEqual((await visit('status')).card, ['microphone']);
    assert.deepEqual((await visit('status')).card, []);
    saved = undefined;
    microphone = 'granted';
    screen = 'not-determined';
    app = boot('fresh');
    const failure = await visit('enable');
    assert.deepEqual(failure.failed, ['screen']);
    assert.ok(failure.card.includes('screen'));
    assert.deepEqual(calls, ['microphone', 'screen']);
    assert.deepEqual(opened, ['x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture',
      'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture']);
    screen = 'granted';
    await visit('screen');
    assert.equal(opened.length, 2);
    assert.equal(calls.length, 2);
    saved = undefined;
    microphone = 'not-determined';
    app = boot('fresh', false);
    const refusal = await visit('enable');
    assert.equal(calls.at(-1), 'microphone');
    assert.ok(refusal.card.includes('microphone'));
    assert.equal(refusal.rows?.microphone, 'denied');
    assert.equal(opened.at(-1), 'x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone');
    return { ok: true };
  },
}];
