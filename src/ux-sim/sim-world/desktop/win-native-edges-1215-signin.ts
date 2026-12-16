import assert from 'node:assert/strict';
import type { SimWorldScenario } from '../types.js';
import { FirstRunSetup, type SetupDeps } from '../../../../apps/desktop/src/first-run-setup.js';
import { DEFAULT_NEXUS_HTTP_PORT } from '../../../nexus/default-port.js';

async function observe() {
  const rows = [];
  for (const timing of ['before', 'during'] as const) {
    let setupMode = true;
    let starts = 0, restarts = 0, opens = 0;
    const unused = (): never => { throw new Error('unexpected operation'); };
    const deps: SetupDeps = {
      platform: 'win32', uid: 0, resolveBin: () => 'elanous.exe', isRegistered: () => true,
      health: async () => ({ up: true, baseUrl: `http://127.0.0.1:${DEFAULT_NEXUS_HTTP_PORT}`, setupMode }),
      readConsent: () => ({ account: 'not-now' }), writeConsent() {}, openApp() { opens++; },
      httpGet: unused, saveInstaller: unused, openInPane: unused, run: unused, sleep: async () => {},
      runDaemonHost: async () => { restarts++; setupMode = false; return { code: 0, stdout: '' }; },
      redeemCode: async () => ({ ok: true, line: 'Event applied' }),
      spawnSignIn(_bin, _args, emit) {
        starts++;
        let stop!: () => void;
        const done = new Promise<number>(resolve => { stop = () => resolve(0); });
        queueMicrotask(() => {
          emit('{"t":"line","text":"Waiting for approval"}');
          emit('{"t":"line","text":"Then run `eln onboarding sign-in` again."}');
          void setup.answerCode('fixture');
        });
        return { done, stop, answer: unused };
      },
    };
    const setup = new FirstRunSetup(deps);
    const views: string[] = [];
    setup.onChange(view => views.push(JSON.stringify(view)));
    if (timing === 'before') await setup.answerCode('fixture');
    await setup.start();
    const output = views.join(' ') + setup.logText().join(' ');
    assert.doesNotMatch(output, /eln onboarding sign-in/);
    if (timing === 'during') assert.match(output, /Waiting for approval/);
    const view = setup.snapshot();
    rows.push([timing, starts, restarts, opens, view.steps[0]?.detail, view.finished]);
  }
  assert.deepEqual(rows, [['before', 0, 1, 1, 'Event applied', true], ['during', 1, 1, 1, 'Event applied', true]]);
  return { rows };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WIN-NATIVE-EDGES-1215-SIGNIN',
  title: 'Windows filters CLI hints and completes codes before and during sign-in',
  async run(ctx) {
    ctx.recorder.event('windows.signin', await observe());
    return { ok: true };
  },
}];
