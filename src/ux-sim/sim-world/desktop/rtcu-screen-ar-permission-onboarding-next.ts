import assert from 'node:assert/strict';
import type { SimWorldScenario } from '../types.js';
import { desktopPermissions, handlePermissionUrl, type PermissionView } from '../../../../apps/desktop/src/health-doctor.js';
import { macGuide } from '../../../../apps/desktop/src/screen-ar/screen-ar-mac.js';
import { requestPermission, type PermissionState } from '../../../../apps/desktop/src/os-permissions.js';
import { fakeClock } from './rtcu-screen-ar-guide-schema.js';

// Synthetic OS/helper events enter the live settings URL handler and AR guide.
// Process lifecycle edges are n/a: this scene spawns no processes.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-RTCU-SCREEN-AR-PERMISSION-ONBOARDING-NEXT-PROOF',
  title: 'Missing permission → card → retry → allow → one screen capture',
  async run() {
    let saved: PermissionState | undefined;
    let allowed = false, allowOnShow = false, captures = 0;
    const views: PermissionView[] = [], events: string[] = [];
    const os = {
      getMediaAccessStatus: (key: string) => key === 'screen' && !allowed ? 'denied' : 'granted',
      isTrustedAccessibilityClient: () => true,
      askForMediaAccess: async () => true,
    };
    const capturer = { async getSources() {
      if (!allowed) throw Error('permission denied');
      captures++;
      return [{ id: 'synthetic-screen' }];
    } };
    const guide = macGuide({ os, clock: fakeClock(), targets: () => [], open: async () => {},
      record: kind => { events.push(kind); },
      async ask(action, fields) {
        if (action === 'version') return { version: '27.2' };
        if (action === 'probe') {
          const granted = fields?.key !== 'tcc.screen-capture' || allowed;
          return { granted, verified: granted };
        }
        if (action === 'locate') return { rect: [0, 0, 100, 40], hint: 'allow' };
        if (action === 'show' && allowOnShow) allowed = true;
        return {};
      },
    });
    const doctor = desktopPermissions({ guide, os, desktopCapturer: capturer, version: 'test',
      load: () => saved, save: value => { saved = value; }, adHoc: () => false, open() {}, log() {},
    });
    const visit = (action: string) => handlePermissionUrl('elanous://screen-command/' + action,
      'http://localhost:3000/app/settings', 'http://localhost:3000', doctor, view => views.push(view));
    await visit('enable');
    assert.equal(views.some(v => v.card.includes('screen') && v.rows?.screen === 'denied'), true);
    assert.ok(events.includes('needs-human'));
    assert.equal(saved?.guidedVersion, undefined);
    assert.equal(captures, 0);
    allowOnShow = true;
    await visit('status');
    assert.equal(allowed, false); // Focus refresh does not reopen the failed guide.
    await visit('retry');
    assert.ok(events.includes('guide.done'));
    assert.equal(saved?.guidedVersion, 'test');
    assert.equal(views.at(-1)?.rows?.screen, 'granted');
    await requestPermission('screen', os, capturer);
    assert.equal(captures, 1); // Cell done criterion: one operation after permission.
    await visit('disable');
    allowed = false;
    await visit('retry');
    assert.equal(allowed, false);
    return { ok: true };
  },
}];
