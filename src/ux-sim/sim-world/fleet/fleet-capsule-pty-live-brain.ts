import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { defaultSeams } from '../../../self-implement/seams.js';
import { applyCliUniverseFlags } from '../../../cli/universe-flags.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FLEET-CAPSULE-PTY-LIVE-BRAIN', title: 'Capsule PTY preserves the live brain',
  async run(ctx) {
    const savedEnv = process.env, savedArgv = process.argv;
    const root = join(ctx.universeRoot, '.elanous-test');
    mkdirSync(root, { recursive: true });
    const relay = { ELANOUS_LLM_MODEL: 'hq:fixture', ELANOUS_LLM_PROVIDER: 'auto',
      ELANOUS_BRAIN_RELAY_URL: 'https://relay.invalid', ELANOUS_BRAIN_RELAY_FALLBACK_MODEL: 'fixture:fallback' };
    try {
      process.env = { HOME: ctx.universeRoot, PATH: savedEnv.PATH, NODE_ENV: 'test', ELANOUS_HARNESS_ENTRANCE: 'fleet-child-harness', ...relay };
      let launch: any;
      const seams = defaultSeams({ configDir: root, stateDir: root, ptyAvailable: () => true,
        runHeadlessGoalLoopPty: async opts => { launch = opts; return { ok: true, reachedCompletion: true, transcript: '', toolCalls: 1, timedOut: false, exitReason: 'child-exit', exitCode: 0, ptyId: 'fixture' }; } });
      await seams.implement({ cwd: ctx.universeRoot, feature: 'fixture', runId: 'fixture' });
      if (!launch) return { ok: false, reason: 'no PTY launch', diff: 'missing launch' };
      const child = launch.childEnv;
      const carried = Object.entries(relay).every(([key, value]) => child[key] === value)
        && child.ELANOUS_HARNESS_ENTRANCE === 'fleet-child-harness' && launch.stateDir === root && launch.stateDirSource === 'derived';
      const modes: string[] = [];
      for (const extra of [{}, { ELANOUS_SIM_UNIVERSE: '1' }, { ELANOUS_TEST_FAKE_LLM: '1' }]) {
        process.env = { HOME: ctx.universeRoot, PATH: savedEnv.PATH, ...child, ...extra, ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: launch.stateDirSource };
        process.argv = ['bun', 'elanous', '--config-dir', root];
        applyCliUniverseFlags();
        modes.push(process.env.ELANOUS_LLM_MODE ?? 'default');
      }
      ctx.recorder.event('capsule.pty.brain', { carried, modes });
      return carried && JSON.stringify(modes) === JSON.stringify(['default', 'fake', 'fake'])
        ? { ok: true } : { ok: false, reason: 'capsule PTY brain mismatch', diff: JSON.stringify({ carried, modes }) };
    } finally { process.env = savedEnv; process.argv = savedArgv; }
  },
}];
