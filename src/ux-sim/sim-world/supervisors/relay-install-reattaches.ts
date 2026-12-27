import { installRelayAgent } from '../../../llm/brain-relay/install.js';
import type { SimWorldScenario } from '../types.js';
import { join } from 'node:path';

const scenario: SimWorldScenario = {
  id: 'RELAY-INSTALL-REATTACHES',
  title: 'Relay installation preserves the serving generation on bootstrap failure',
  async run(ctx) {
    const failures: string[] = [];
    for (const mode of ['absent', 'loaded', 'unknown', 'cleanup-fails'] as const) {
      const home = join(ctx.universeRoot, mode, 'home');
      const stateDir = join(ctx.universeRoot, mode, 'state');
      const plist = join(home, 'Library', 'LaunchAgents', 'com.elanous.brain-relay.g1.plist');
      let contents: string | null = 'PREVIOUS';
      let loaded = mode === 'loaded' || mode === 'cleanup-fails';
      let bootouts = 0;
      const result = await installRelayAgent({ stateDir, home, execPath: '/bin/runtime', cliPath: '/bin/entry' }, {
        platform: 'darwin', token: 'test-token', uid: () => 501, breach: () => {}, probe: () => null,
        read: path => path === plist ? contents : null,
        write: (path, text) => { if (path === plist) contents = text; },
        remove: path => { if (path === plist) contents = null; },
        launchctl: args => {
          if (args[0] === 'bootstrap') return { status: null, stderr: 'timed out' };
          if (args[0] === 'bootout') { bootouts++; if (mode !== 'cleanup-fails') loaded = false; return { status: mode === 'cleanup-fails' ? 5 : 0, stderr: '' }; }
          if (mode === 'unknown') return { status: null, stderr: 'Could not find service' };
          return { status: loaded ? 0 : 113, stderr: '' };
        },
      });
      const retained = mode === 'unknown' || mode === 'cleanup-fails';
      const ok = !result.ok && (retained ? contents !== 'PREVIOUS' && contents !== null : contents === 'PREVIOUS')
        && bootouts === (mode === 'loaded' || mode === 'cleanup-fails' ? 1 : 0);
      ctx.recorder.event('relay-bootstrap-failure', { mode, ok, bootouts, retained });
      if (!ok) failures.push(`${mode}: unexpected rollback state`);
    }
    return failures.length ? { ok: false, diff: failures.join('\n') } : { ok: true };
  },
};

export const simWorldScenarios: readonly SimWorldScenario[] = [scenario, { ...scenario, id: 'GOAL-LAND-REPAIR-51305-PROOF' }];
