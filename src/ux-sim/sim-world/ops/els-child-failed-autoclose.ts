// ELS-CHILD-FAILED-AUTOCLOSE — synthetic child events, real child tabs and journal.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createChildTabs } from '../../../els/child-tabs.js';
import { createElsCore } from '../../../els/core.js';
import { loadJournal, saveJournal } from '../../../els/journal.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'ELS-CHILD-FAILED-AUTOCLOSE',
    title: 'Failed child tabs close after leaving a parent result',
    async run(ctx) {
      const journal = join(ctx.universeRoot, 'child-tabs.json');
      const closed: string[] = [];
      const core = createElsCore({
        load: () => loadJournal(journal),
        save: (state) => saveJournal(journal, state),
        spawn: () => { throw new Error('The virtual child scene must never spawn a PTY'); },
        onVirtualClosed: (pane) => closed.push(pane),
      });
      core.start();
      let now = 0;
      const timers = new Map<number, { due: number; fn: () => void }>();
      let nextTimer = 0;
      const lines: string[] = [];
      const tabs = createChildTabs({
        core, tickMs: 0, now: () => now,
        notifyParent: (_ws, line) => lines.push(line),
        setTimer: (fn, ms) => {
          const id = ++nextTimer;
          timers.set(id, { due: now + ms, fn });
          return id;
        },
        clearTimer: (id) => { timers.delete(Number(id)); },
      });
      const advance = (ms: number) => {
        now += ms;
        for (const [id, timer] of timers) {
          if (timer.due > now) continue;
          timers.delete(id);
          timer.fn();
        }
      };
      const ws = 'child-tabs-scene';
      const start = (id: string) => tabs.start({ id, ws, label: id, cwd: ctx.universeRoot, source: 'subagent', immediateTab: true });
      const titles = () => loadJournal(journal).panes.map((pane) => pane.title);
      for (const id of ['a', 'b', 'c', 'pinned', 'e', 'f']) assert.equal(start(id).exitCode, 0);
      assert.equal(titles().length, 5); // Four individual tabs and a shared bundle.
      assert.equal(tabs.pin('pinned').exitCode, 0);
      for (const id of ['a', 'b', 'c']) assert.equal(tabs.end(id, true, 'Complete').exitCode, 0);
      for (const id of ['pinned', 'e', 'f']) assert.equal(tabs.end(id, false, 'Synthetic failure').exitCode, 0);
      advance(10_000);
      assert.equal(titles().length, 2);
      assert.deepEqual(start('e'), { exitCode: 1, message: 'els child: e already started' });
      advance(589_999);
      assert.equal(titles().length, 2);
      advance(1);
      assert.deepEqual(titles(), ['↳ ◇ subagent · pinned 🔴']);
      assert.deepEqual(lines, [
        '◇ a [subagent] done: Complete',
        '◇ b [subagent] done: Complete',
        '◇ c [subagent] done: Complete',
        '◇ pinned [subagent] FAILED: Synthetic failure',
        '◇ e [subagent] FAILED: Synthetic failure',
        '◇ f [subagent] FAILED: Synthetic failure',
      ]);
      ctx.recorder.event('child-tabs.settled', { tabs: titles(), parentResults: lines.length });

      assert.equal(start('dismissed').exitCode, 0);
      assert.equal(tabs.end('dismissed', false, 'Synthetic failure').exitCode, 0);
      const dismissedPane = loadJournal(journal).panes[1]!.id;
      assert.equal(tabs.dismiss('dismissed').exitCode, 0);
      assert.equal(start('dismissed').exitCode, 0); // An old timer must leave the new generation alone.
      assert.equal(tabs.start({ id: 'graph', ws, label: 'Graph', cwd: ctx.universeRoot, source: 'graph' }).exitCode, 0);
      assert.equal(tabs.end('graph', false, 'Synthetic failure').exitCode, 0);
      assert.equal(tabs.scene('graph', { kind: 'invest-research', model: {
        title: 'Graph end card',
        fanout: { parent: { name: 'Graph', state: 'failed' }, children: [] },
        steps: [],
      } }).exitCode, 0);
      advance(600_000);
      assert.equal(closed.filter((pane) => pane === dismissedPane).length, 1);
      assert.deepEqual(titles(), ['↳ ◇ subagent · pinned 🔴', '↳ ◇ subagent · dismissed 🟢', '↳ ⎔ graph · Graph 🔴']);
      assert.match(loadJournal(journal).panes[2]!.scrollback, /Graph end card/);
      ctx.recorder.event('child-tabs.edges', { dismissedCloses: 1, graphEndCard: true, duplicateRejected: true });
      return { ok: true };
    },
  },
];
