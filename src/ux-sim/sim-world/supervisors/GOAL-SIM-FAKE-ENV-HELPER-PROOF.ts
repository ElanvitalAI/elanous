import { fakeEnv } from '../../simkit/fake-env.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SIM-FAKE-ENV-HELPER-PROOF',
  title: 'A scene supplies only its own environment keys',
  async run({ universeRoot, recorder }) {
    // The PWA env pass checks this assignment with Next's required NODE_ENV.
    const env: NodeJS.ProcessEnv = fakeEnv({ HOME: universeRoot });
    const defaults = fakeEnv();
    const checks = {
      typedDefaults: env.NODE_ENV === 'test' && defaults.NODE_ENV === 'test',
      isolated: env.HOME === universeRoot && Object.keys(env).every(key => key === 'HOME' || key === 'NODE_ENV')
        && Object.keys(defaults).every(key => key === 'NODE_ENV'),
      explicitMode: fakeEnv({ NODE_ENV: 'development' }).NODE_ENV === 'development',
    };
    recorder.event('fake-env', checks);
    return Object.values(checks).every(Boolean) ? { ok: true } : { ok: false, diff: JSON.stringify(checks) };
  },
}];
