// A-PLUGIN-TRIAL-ALWAYS-ENDS — since #65827 (1 January) a plugin's entry is started once in a child process before it is made
// active. The host waited for that child without a limit and the runner never ended itself: a plugin that left a timer running
// held «/plugin activate» for ever and its child stayed behind. Played here with real child processes and the real host.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PluginHost } from '../../../plugins/core/host.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch { return false; } };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'A-PLUGIN-TRIAL-ALWAYS-ENDS',
  title: 'A plugin that leaves a timer running becomes active; one whose start never returns is cut at the limit and said plainly',
  async run(ctx) {
    try {
      const userDir = join(ctx.universeRoot, 'user-plugins');
      const put = (id: string, lines: string[]) => {
        mkdirSync(join(userDir, id), { recursive: true });
        writeFileSync(join(userDir, id, 'plugin.json'), JSON.stringify({ id, name: id, version: '1.0.0', main: './plugin.ts' }));
        writeFileSync(join(userDir, id, 'plugin.ts'), lines.join('\n'));
      };
      const pidOf = (id: string) => join(userDir, `${id}.pid`);
      const said: string[] = [];
      const hooks = { log: (line: string) => { said.push(line); }, hudSet: () => {}, requestRender: () => {}, focusPane: () => {} };

      // C1: a timer in the module and one in initialState: the plugin becomes active with its state, and the trial process is gone
      put('keeps-a-timer', [
        `import { writeFileSync } from 'node:fs';`,
        `writeFileSync(${JSON.stringify(pidOf('keeps-a-timer'))}, String(process.pid));`,
        `setInterval(() => {}, 1000);`,
        `export default { name: 'keeps-a-timer', version: '1.0.0', panes: {}, initialState() { setInterval(() => {}, 1000); return { started: true }; } };`,
      ]);
      // C2 and E1: a start that never returns
      put('never-returns', [
        `import { writeFileSync } from 'node:fs';`,
        `writeFileSync(${JSON.stringify(pidOf('never-returns'))}, String(process.pid));`,
        `export default { name: 'never-returns', version: '1.0.0', panes: {}, async initialState() { setInterval(() => {}, 1000); await new Promise(() => {}); return {}; } };`,
      ]);
      const LIMIT_MS = 1500; // source: a short limit for the played slow plugin; the shipped one is graphs/policies/plugin-activation.yaml
      const host = new PluginHost(hooks, null, { userDir, stateRoot: join(ctx.universeRoot, 'state'), trialLimitMs: LIMIT_MS });
      await host.discover();

      await host.activate('keeps-a-timer');
      assert.deepEqual(host.active()?.state, { started: true }, 'C1: the plugin with a running timer is not active with its own state');
      const first = Number(readFileSync(pidOf('keeps-a-timer'), 'utf8'));
      assert.notEqual(first, process.pid, 'C1: the entry ran in the host, not in a trial process');
      assert.equal(alive(first), false, 'C1: the trial process of an active plugin stayed behind');
      await host.deactivate('keeps-a-timer');

      const started = Date.now();
      let refused = '';
      try { await host.activate('never-returns'); } catch (error) { refused = error instanceof Error ? error.message : String(error); }
      const took = Date.now() - started;
      assert.ok(refused.includes('plugin "never-returns" did not finish starting within 1.5 seconds, so its trial process was ended and the plugin is not active'), `C2: the refusal is not said plainly · «${refused}»`);
      assert.ok(said.some(line => line.includes('did not finish starting within 1.5 seconds')), 'C2: the host\'s log does not say it');
      assert.ok(took < 10_000, `C2: the cut came after ${took} ms`); // source: the 1.5 s limit plus the start of one child process
      assert.equal(host.active(), null, 'C2: a plugin whose start was cut counts as active');
      const second = Number(readFileSync(pidOf('never-returns'), 'utf8'));
      assert.equal(alive(second), false, 'E1: the child of the cut start stayed behind');
      assert.equal(alive(process.pid), true);

      // E2: after a cut start another plugin still activates (the host is not left half way)
      await host.activate('keeps-a-timer');
      assert.deepEqual(host.active()?.state, { started: true }, 'E2: nothing activates after a cut start');
      await host.deactivate('keeps-a-timer');

      ctx.recorder.event('plugin-trial.ends', { cutAfterMs: took, limitMs: LIMIT_MS });
      return { ok: true };
    } catch (error) {
      return simWorldFailure(error instanceof Error ? error.message : String(error));
    }
  },
}];
