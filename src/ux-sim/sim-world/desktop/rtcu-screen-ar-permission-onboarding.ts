import assert from 'node:assert/strict';
import { desktopPermissions } from '../../../../apps/desktop/src/health-doctor.js';
import type { PermissionState } from '../../../../apps/desktop/src/os-permissions.js';
import { macGuide } from '../../../../apps/desktop/src/screen-ar/screen-ar-mac.js';
import { fakeClock } from './rtcu-screen-ar-guide-schema.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RTCU-SCREEN-AR-PERMISSION-ONBOARDING',
  title: 'Screen commands verify each Mac grant and recover only lost grants after updates',
  async run(ctx) {
    for (const version of ['27.2', '27.3']) {
      let saved: PermissionState | undefined, round = 0;
      const counts = new Map<string, number>();
      const events: string[] = [], links: string[] = [], texts: string[] = [];
      const os = { getMediaAccessStatus: () => 'granted', isTrustedAccessibilityClient: () => true,
        askForMediaAccess: async () => true };
      const guide = macGuide({
        os, clock: fakeClock(), targets: () => ['Editor', 'Viewer'],
        open: async url => { links.push(url.split('?')[1]!); },
        record(kind, data) {
          events.push(kind + ':' + (data.step ?? ''));
          ctx.recorder.event('desktop.screen-ar.' + kind, { ...data, version, round });
        },
        async ask(action, fields = {}) {
          switch (action) {
            case 'version': return { version };
            case 'probe': {
              const key = String(fields.key);
              const n = counts.get(key) ?? 0;
              counts.set(key, n + 1);
              if (round && key !== 'tcc.screen-capture') return { granted: true, verified: true };
              return { granted: round > 0 || n > 0, verified: round !== 2 && n >= 2 };
            }
            case 'locate': return { rect: [12, 34, 56, 78], hint: fields.step === 'screen-capture' ? 'allow' : 'add' };
            case 'show':
              assert.deepEqual(fields.rect, [12, 34, 56, 78]);
              texts.push(String(fields.text));
              return {};
            case 'clear': case 'request-listen': return {};
            default: throw Error('unexpected operation ' + action);
          }
        },
      });
      async function visit() {
        counts.clear(); events.length = links.length = texts.length = 0;
        const doctor = desktopPermissions({ guide, os, version: String(round), load: () => saved,
          save: state => { saved = state; }, adHoc: () => false, log() {}, open: assert.fail,
          desktopCapturer: { getSources: async () => [] } });
        doctor.check('startup');
        await doctor.navigate(round ? 'status' : 'enable', () => {});
      }
      await visit();
      assert.deepEqual(links, ['Privacy_ScreenCapture', 'Privacy_Accessibility', 'Privacy_ListenEvent', 'Privacy_Microphone']);
      const control = version === '27.2' ? 'accessibility' : 'app-protection-override';
      assert.deepEqual(events.filter(e => e.startsWith('step.done')), ['screen-capture', control, 'input-monitoring', 'microphone'].map(s => 'step.done:' + s));
      assert.ok(texts.some(t => t.includes('Choose Allow')));
      assert.ok(texts.some(t => version === '27.2' ? t.startsWith('Accessibility') :
        t.startsWith('System & App Protection Override') && t.includes('+') && t.includes('Editor, Viewer')));
      if (!events.includes('stale-grant:screen-capture'))
        return simWorldFailure('Screen capture advanced on preflight alone', 'unverified grant');
      assert.ok(events.includes('guide.done:'));
      round++;
      await visit();
      assert.deepEqual(links, ['Privacy_ScreenCapture']);
      assert.ok(events.includes('guide.done:'));
      round++;
      await visit();
      assert.deepEqual(links, ['Privacy_ScreenCapture']);
      assert.ok(events.includes('needs-human:screen-capture') && !events.includes('guide.done:'));
    }
    return { ok: true };
  },
}];
