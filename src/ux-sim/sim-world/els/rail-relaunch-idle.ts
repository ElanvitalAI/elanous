// ELS-RAIL-RELAUNCH-IDLE: synthetic rail notification drives the real attach view reducer.
import { createAttachApp, type AttachAppDeps, type RelaunchView } from '../../../els/attach-app.js';
import type { AttachHandlers, Attached } from '../../../els/attach-client.js';
import type { SimWorldScenario } from '../types.js';

const cell = 'ELS-RAIL-RELAUNCH-IDLE';
function check(value: unknown, message: string): asserts value { if (!value) throw new Error(message); }

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: cell,
  title: 'Synthetic rail update waits for idle and restores selected pane and scrollback',
  async run(ctx) {
    let now = 0;
    const idleMs = 3000;
    const panes = [
      { address: 'operator/t1/p1', workspace: 'operator', pane: 'p1', title: 'one', state: 'idle' },
      { address: 'review/t1/p2', workspace: 'review', pane: 'p2', title: 'two', state: 'working' },
    ];
    const oldBuild = { sha: 'old', builtAt: 1 }, newBuild = { sha: 'rail-new', builtAt: 2 };
    let listing = JSON.stringify({ panes });
    const prepares: string[] = [];
    const make = (ownBuild: typeof oldBuild, resume?: RelaunchView) => {
      let tick = () => {};
      const attachments: { pane: string; handlers: AttachHandlers; typed: string[]; scrolls: number[]; detached: boolean }[] = [];
      const requests: string[] = [], writes: string[] = [];
      const deps: AttachAppDeps = {
        request: async req => { requests.push(req.op); return { exitCode: 0, message: req.op === 'ls' ? listing : '' }; },
        attach: (pane, _size, handlers): Attached => {
          const a = { pane, handlers, typed: [] as string[], scrolls: [] as number[], detached: false };
          attachments.push(a);
          return { input: bytes => { a.typed.push(bytes); }, resize: () => {}, scroll: lines => { a.scrolls.push(lines); }, detach: () => { a.detached = true; } };
        },
        write: text => { writes.push(text); }, size: () => ({ cols: 120, rows: 24 }), cwd: '/sim',
        env: { SHELL: '/bin/sh' }, setInterval: fn => { tick = fn; return 0; }, clearInterval: () => {}, pollMs: 1000,
        chatCommand: ['/sim/elanous'], memory: { load: () => ({ lastPane: 'p1' }), save: () => {} },
        now: () => now, ownBuild, relaunch: { idleMs, resume, prepare: async sha => { prepares.push(sha); return true; } },
      };
      const app = createAttachApp(deps);
      return { app, attachments, requests, writes, tick: () => tick() };
    };
    const old = make(oldBuild);
    await old.app.start('p2');
    const before = old.attachments.at(-1);
    check(before?.pane === 'p2', 'selected pane not attached');
    before.handlers.onFrame({ pane: 'p2', seq: 1, screen: 'scrollback marker', back: 12, rows: 12, cols: 80 });
    // Simulate the server's rail-published build and refresh SHA, not a real deployment.
    listing = JSON.stringify({ panes, serverBuild: newBuild, clientRefreshSha: newBuild.sha });
    ctx.recorder.event('rail.synthetic-update', { sha: newBuild.sha });
    old.tick(); await Bun.sleep(0);
    check(old.writes.at(-1)?.includes('Update ready'), 'pending update not shown');
    now += idleMs - 1;
    old.app.key('typing'); old.tick(); await Bun.sleep(0);
    check(prepares.slice().length === 0 && !before.detached && before.typed.includes('typing'), 'active viewer restarted');
    ctx.recorder.event('rail.idle-wait', { activeInputDelivered: true, restartedWhileActive: false });
    now += idleMs;
    old.tick();
    const outcome = await Promise.race([old.app.done, Bun.sleep(2000).then(() => { throw new Error('idle relaunch timeout'); })]);
    check(prepares.length === 1 && prepares[0] === newBuild.sha && before.detached, 'idle relaunch did not prepare and detach');
    check(outcome.relaunch?.pane === 'p2' && outcome.relaunch.back === 12, 'relaunch state lost');
    const next = make(newBuild, outcome.relaunch);
    await next.app.start();
    const after = next.attachments[0];
    check(after?.pane === 'p2', 'wrong pane restored');
    after.handlers.onFrame({ pane: 'p2', seq: 1, screen: 'scrollback marker', back: 0, rows: 12, cols: 80 });
    check(after.scrolls.includes(12), 'scrollback position not restored');
    check(!next.requests.includes('new'), 'relaunch created a new pane');
    check(!next.writes.at(-1)?.includes('Update ready'), 'new view still stale');
    next.app.key('\u0002q');
    ctx.recorder.event('rail.relaunch-restored', { pane: after.pane, back: 12, newPaneCreated: false });
    ctx.recorder.event('done-when', { cell, pass: true, synthetic: true });
    ctx.recorder.event('simkit.metric', { tasks: 3, completed: 3, hints: 0, calls: 1, timeMs: now });
    return { ok: true };
  },
}];
