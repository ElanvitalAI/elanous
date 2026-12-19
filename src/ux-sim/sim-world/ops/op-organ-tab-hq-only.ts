import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { writeLoopViewTab } from '../../../loop-agent/v3/loop-view.js';
import { reconcileLoopTabs } from '../../../loops/trigger-cli.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const pane = (tab: string, reach: 'local' | 'up' = 'local', state = 'alive') => ({
  tab, reach, state, title: 'OP', workspace: 'OP', command: ['eln', 'loop', 'view', 'op-organ'],
  address: `${reach === 'local' ? 'els' : 'peer'}:wop/${tab}/p1`,
});

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'OP-ORGAN-TAB-HQ-ONLY',
  title: 'Only the active HQ opens the OP organ tab across a handover',
  async run(ctx) {
    const a = join(ctx.universeRoot, 'a');
    const b = join(ctx.universeRoot, 'b');
    const workspaces = [{ id: 'wop', name: 'OP' }, { id: 'wsup', name: 'SUP' }];
    async function tick(state: string, hqHere: boolean, panes: ReturnType<typeof pane>[]) {
      mkdirSync(state, { recursive: true });
      const actions: string[][] = [];
      await reconcileLoopTabs(repo, state, {
        hqHere,
        els(args) {
          if (args[0] === 'new' && args.includes('op-organ')) {
            const loop = args.indexOf('loop');
            actions.push([args[0], args[2], ...args.slice(loop, loop + 3)]);
          } else if (args[0] === 'tab' || args[0] === 'rename') actions.push(args);
          return { status: 0, stdout: args[0] === 'ls' ? JSON.stringify({ workspaces, panes }) : '', stderr: '' };
        },
      });
      ctx.recorder.event('loop-tabs', { host: state === a ? 'a' : 'b', hqHere, panes, actions });
      return actions;
    }

    const initial = await tick(a, true, [pane('ghost', 'up')]);
    const cleanup = await tick(b, false, [pane('ghost'), pane('dead', 'local', 'exited'), pane('first', 'up')]);
    const oldHq = await tick(a, false, [pane('first')]);
    const newHq = await tick(b, true, []);
    writeLoopViewTab(a, { agent: 'op-organ', open: true });
    const recorded = await tick(a, false, [pane('manual'), pane('second', 'up')]);

    const actual = { initial, cleanup, oldHq, newHq, recorded };
    const expected = {
      initial: [['new', 'OP', 'loop', 'view', 'op-organ']],
      cleanup: [['tab', 'close', '--yes', 'ghost'], ['tab', 'close', '--yes', 'dead']],
      oldHq: [['tab', 'close', '--yes', 'first']],
      newHq: [['new', 'OP', 'loop', 'view', 'op-organ']],
      recorded: [],
    };
    if (JSON.stringify(actual) !== JSON.stringify(expected)) {
      return simWorldFailure(`Expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    }
    return { ok: true };
  },
}];
