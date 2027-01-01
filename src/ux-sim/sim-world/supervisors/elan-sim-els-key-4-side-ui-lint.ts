// Exercise the registered side UI lint command in isolated CLI processes.
import { writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createAttachApp } from '../../../els/attach-app.js';
import type { ElsRequest } from '../../../els/server.js';
import { simCli } from '../../in-process-cli.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const screen = resolve(import.meta.dir, '../../../../graphs/ui/screens/elan-sim.yaml');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-SIM-ELS-KEY-4-SIDE-UI-LINT',
  title: 'els side ui lint returns the lint verdict as its exit code',
  async run(ctx) {
    const invalid = join(ctx.universeRoot, 'invalid.yaml');
    writeFileSync(invalid, 'component: bad@1\nbody:\n  - button: { label: x, key: z, onClick: { emit: sim.nope } }\n');
    const run = (file: string) => simCli(['side', 'ui', 'lint', file], {
      mode: 'spawn', allowPaths: [['side']], stateRoot: ctx.universeRoot, cwd: ctx.universeRoot,
      env: { NODE_ENV: 'development', HERDR_ENV: '' },
    });
    const good = await run(screen);
    const bad = await run(invalid);
    ctx.recorder.event('ui.lint', { good: good.exitCode, bad: bad.exitCode });
    if (good.exitCode !== 0 || !good.stdout.includes('elan-sim@1')) return simWorldFailure(`valid screen: rc=${good.exitCode} stdout=${good.stdout} stderr=${good.stderr}`);
    if (bad.exitCode !== 1 || !bad.stderr.includes('[unknown-verb]')) return simWorldFailure(`invalid component: rc=${bad.exitCode} stdout=${bad.stdout} stderr=${bad.stderr}`);
    for (const title of ['BRD', 'unknown']) {
      const targets: string[] = [];
      const inputs: string[] = [];
      const requests: ElsRequest[] = [];
      const writes: string[] = [];
      const app = createAttachApp({
        request: async (request) => {
          requests.push(request);
          return { exitCode: 0, message: request.op === 'ls' ? JSON.stringify({ workspaces: [], tabs: [], panes: [{ address: 'w1/t1/p1', workspace: 'local', pane: 'p1', title: 'chat', state: 'idle', cwd: ctx.universeRoot, kind: 'eln' }] }) : '' };
        },
        attach: () => ({ input: (text) => { inputs.push(text); }, resize: () => {}, scroll: () => {}, detach: () => {} }),
        write: (text) => { writes.push(text); }, size: () => ({ cols: 160, rows: 24 }),
        cwd: ctx.universeRoot, env: {}, setInterval: () => 0, clearInterval: () => {},
        // source: src/els/right-panel-attach.test.ts — polling is disabled by the fake interval.
        pollMs: 60_000, chatCommand: ['elanous'], memory: { load: () => ({}), save: () => {} }, vault: () => ctx.universeRoot,
        rightViews: [{ id: 'sim', title: 'Sim', create: () => ({ id: 'sim', title: 'Sim', render: () => [], key: () => 'consumed', target: (name) => { targets.push(name); return name === 'BRD'; } }) }],
        remote: { list: async () => ({ exitCode: 0, message: JSON.stringify({ hosts: [], workspaces: [], tabs: [], panes: [{ ws: 'w2', tab: 't2', pane: 'p2', title, cwd: '/x', state: 'idle', host: 'herdr', reach: 'up', address: 'herdr:w2/t2/p2' }] }) }), read: async () => ({ exitCode: 0, message: 'REMOTE SCREEN' }) },
      });
      await app.start('p1');
      // Let the asynchronous remote listing settle before selecting its tab (src/els/right-panel-attach.test.ts).
      await Bun.sleep(20);
      app.key('\u0002w');
      // Let remote selection complete before sending the shortcut (src/els/right-panel-attach.test.ts).
      await Bun.sleep(20);
      app.key('\u0002I');
      const shown = (writes.at(-1) ?? '').replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '');
      const notice = title === 'BRD' ? 'Sim has the keys' : 'No simulation scenes for this tab';
      ctx.recorder.event('remote.sim', { title, targets, inputs: inputs.length });
      if (targets.length !== 1 || targets[0] !== title || !shown.includes(notice) || inputs.length !== 0 || requests.some((request) => request.op === 'eln-input')) {
        return simWorldFailure(`remote ${title}: targets=${JSON.stringify(targets)} inputs=${inputs.length} notice=${shown.includes(notice)}`);
      }
    }
    return { ok: true };
  },
}];
