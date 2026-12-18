import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createChildTabs } from '../../../els/child-tabs.js';
import { createElsCore } from '../../../els/core.js';
import { emptyJournal } from '../../../els/space.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELS-CHILD-FAILED-AUTOCLOSE-1',
  title: 'Failed child tabs leave one result line and schedule closure',
  async run(ctx) {
    const results = join(ctx.universeRoot, 'parent.log');
    writeFileSync(results, '');
    let journal = emptyJournal();
    const core = createElsCore({
      load: () => journal,
      save: next => { journal = next; },
      spawn: () => { throw new Error('Unexpected PTY'); },
    });
    core.start();
    let now = 0;
    const timers = new Map<unknown, { fn: () => void; due: number }>();
    const tabs = createChildTabs({
      core, now: () => now,
      notifyParent: (ws, line) => appendFileSync(results, `${ws} ${line}\n`),
      setTimer: (fn, ms) => { const handle = {}; timers.set(handle, { fn, due: now + ms }); return handle; },
      clearTimer: handle => { timers.delete(handle); },
    });
    for (const id of ['refill', 'control']) {
      tabs.start({ id, ws: 'DSP', label: id, source: 'harness', immediateTab: true, cwd: ctx.universeRoot });
    }
    tabs.end('refill', false, 'empty');
    tabs.end('refill', false, 'duplicate');
    const failed = 'DSP ⎇ refill [harness] FAILED: empty\n';
    if (readFileSync(results, 'utf8') !== failed) return simWorldFailure('Expected exactly one failed refill result');
    const deadlines = [...timers.values()].map(timer => timer.due);
    if (deadlines.length !== 1 || deadlines[0] !== 600000) {
      return simWorldFailure(`Expected one close at 600000ms, got ${JSON.stringify(deadlines)}`);
    }
    tabs.end('control', true, 'ok');
    for (const [time, count] of [[0, 2], [9999, 2], [10000, 1], [599999, 1], [600000, 0]] as const) {
      now = time;
      for (const [handle, { fn, due }] of timers) {
        if (due > now) continue;
        timers.delete(handle);
        fn();
      }
      const titles = journal.panes.map(pane => pane.title);
      ctx.recorder.event('child-tabs', { now, titles });
      if (titles.length !== count || (count === 1 && titles[0] !== '↳ ⎇ harness · refill 🔴')) {
        return simWorldFailure(`Expected ${count} panes at ${now}ms with refill closing last, got ${JSON.stringify(titles)}`);
      }
    }
    const lines = readFileSync(results, 'utf8');
    return lines === failed + 'DSP ⎇ control [harness] done: ok\n'
      ? { ok: true } : simWorldFailure(`Expected one result per child, got ${JSON.stringify(lines)}`);
  },
}];
