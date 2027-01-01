import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ORGAN-WAKE-READS-TEST-WORLD',
  title: 'Nexus organ wakes reach a pane while test-world wakes are discarded',
  async run(ctx) {
    if (!ctx.universeRoot) return simWorldFailure('missing universe root', 'isolated world is required');
    const root = mkdtempSync(join(ctx.universeRoot, 'organ-wake-'));
    try {
      const modulePath = resolve(import.meta.dir, '../../../loops/msg-wake.ts');
      const observed = [];
      for (const world of ['nexus', 'test']) {
        const home = join(root, world);
        const prod = join(home, '.elanous-hqstate');
        const state = world === 'nexus' ? prod : join(home, 'test-world');
        mkdirSync(prod, { recursive: true });
        mkdirSync(state, { recursive: true });
        symlinkSync(prod, join(home, '.elanous'));
        const code = `
          const w = await import(${JSON.stringify(modulePath)});
          const knocks = [];
          const deps = {
            loopAgentOf: () => null,
            knockLimits: () => ({ knockSeatsMax: 6, personIdleMin: 30 }),
            elsRequest: async r => {
              if (r.op === 'ls') return { exitCode: 0, message: JSON.stringify({ panes: [{ address: 'w1/t1/p1', pane: 'FREE' }] }) };
              if (r.op === 'status') return { exitCode: 0, message: JSON.stringify({ state: 'idle', inputEmpty: true, attached: false }) };
              if (r.op === 'send-verified') { knocks.push(r.pane); return { exitCode: 0, message: 'turn started' }; }
              return { exitCode: 1, message: 'unexpected operation' };
            },
          };
          w.registerSeatPaneAddress({ address: 'FREE', paneId: 'els:w1/t1/p1', kind: 'els', host: 'local', enableWake: true }, deps);
          const outcome = await w.wakeRecipient('FREE', 1, { from: 'OP', kind: 'coord' }, deps);
          console.log(JSON.stringify({ result: outcome.result, knocks }));
        `;
        const { ELANOUS_TEST_USER_HOME: _home, ELANOUS_TEST_USER_HOME_PID: _pid, ELANOUS_MSG_WAKE_LIVE: _live, ...env } = process.env;
        const child = spawnSync(process.execPath, ['-e', code], { encoding: 'utf8', timeout: 20000, env: { ...env, HOME: home, ELANOUS_STATE_DIR: state, ELANOUS_CONFIG_DIR: state, ELANOUS_STATE_DIR_SOURCE: 'explicit' } });
        if (child.error || child.status !== 0) throw new Error(`${world} process failed: ${child.error ?? child.stderr}`);
        const result = JSON.parse(child.stdout.trim().split('\n').at(-1) || 'null');
        observed.push(result);
        ctx.recorder.event('organ-wake', { world, ...result });
      }
      const expected = [{ result: 'injected', knocks: ['FREE'] }, { result: 'skipped-test-universe', knocks: [] }];
      if (JSON.stringify(observed) !== JSON.stringify(expected)) return simWorldFailure('wake world mismatch', `expected ${JSON.stringify(expected)}; observed ${JSON.stringify(observed)}`);
      return { ok: true };
    } catch (error) {
      return simWorldFailure('wake scene failed', String(error));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
