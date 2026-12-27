import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerDesktopVerbs } from '../../../cli/browser-door.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-49713-2',
  title: 'Browser run retains the handoff when notification or polling fails',
  async run(ctx) {
    const path = join(ctx.universeRoot, 'script.ts');
    writeFileSync(path, 'await browser.handoff(); await browser.snapshot();');
    for (const failure of ['notification', 'state', 'throw'] as const) {
      const calls: string[] = [];
      let output = '';
      let exit = 0;
      const cli = new Command();
      registerDesktopVerbs(cli, line => { output = line; }, code => { exit = code; }, {
        screenHost: async () => undefined,
        notify: async () => failure !== 'notification',
        remote: async (_host, verb) => {
          calls.push(verb);
          if (verb === 'handoff') return { ok: true, instance: 'synthetic', handoffId: 'handoff', handoff: { mode: 'handed-off', space: 'work' } };
          if (failure === 'throw') throw new Error('connection lost');
          return { ok: false, code: 'state-failed' };
        },
      });
      await cli.parseAsync(['run', path, '--host', String(ctx.seed), '--json'], { from: 'user' });
      const result = JSON.parse(output);
      assert.equal(result.ok, false);
      assert.equal(exit, 1);
      assert.deepEqual(result.results.map((row: { verb: string }) => row.verb), ['handoff']);
      const step = result.results[0].result;
      assert.equal(step.ok, false);
      assert.equal(step.code, failure === 'notification' ? 'notification-failed' : failure === 'state' ? 'state-failed' : 'browser-unavailable');
      assert.equal(step.handoffResult.ok, true);
      assert.equal(step.handoffResult.handoffId, 'handoff');
      assert.equal(step.handoffResult.handoff.mode, 'handed-off');
      assert.equal(step.handoffId, 'handoff');
      assert.equal(step.handoff.mode, 'handed-off');
      assert.deepEqual(calls, failure === 'notification' ? ['handoff'] : ['handoff', 'state']);
    }
    return { ok: true };
  },
}];
