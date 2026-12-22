import { strict as assert } from 'node:assert';
import { createAgentEventEmitter } from '../../../agent-events/emit.js';
import { createChildTabs } from '../../../els/child-tabs.js';
import { createElsCore } from '../../../els/core.js';
import { emptyJournal } from '../../../els/space.js';
import { runHeadlessGoalLoopPty } from '../../../self-implement/headless-elanous-driver.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-M5-HARNESS-CHILD-LOCAL-TAB-PROOF',
  title: 'One harness child occupies one local tab and reports its terminal outcome',
  async run(ctx) {
    const previous = process.env.ELANOUS_STATE_DIR;
    process.env.ELANOUS_STATE_DIR = ctx.universeRoot;
    try {
      for (const outcome of ['success', 'failure', 'spawn-error'] as const) {
        let journal = emptyJournal();
        const core = createElsCore({ load: () => journal, save: next => { journal = next; },
          spawn: () => { throw new Error('Virtual tabs must not spawn another PTY'); } });
        core.start();
        const notices: string[] = [];
        const timers: Array<() => void> = [];
        const tabs = createChildTabs({ core, notifyParent: (_ws, line) => notices.push(line),
          setTimer: fn => { timers.push(fn); return fn; }, clearTimer: () => {} });
        const actions: string[] = [];
        const emitter = createAgentEventEmitter({ ws: 'proof', socketPath: 'synthetic',
          send: async (_path, frame) => {
            const e = frame.event;
            assert.equal(e.kind, 'child');
            if (e.kind !== 'child') throw new Error('Unexpected event');
            actions.push(e.action);
            if (e.action === 'start') {
              assert.ok(e.source && typeof e.label === 'string');
              const result = tabs.start({ ...e, source: e.source, label: e.label, ws: frame.ws });
              assert.equal(result.exitCode, 0);
              assert.equal(journal.tabs.length, 1, 'C1: one immediate local tab');
              assert.equal(journal.panes[0]?.kind, 'harness-child');
              assert.equal(journal.panes[0]?.cwd, ctx.universeRoot);
            } else if (e.action === 'end') {
              assert.ok(typeof e.ok === 'boolean' && typeof e.summary === 'string');
              assert.equal(e.ok, outcome === 'success');
              assert.equal(tabs.end(e.id, e.ok, e.summary).exitCode, 0);
            }
            return { exitCode: 0, message: '' };
          } });
        let reads = 0;
        const run = runHeadlessGoalLoopPty({ binRoot: ctx.universeRoot, cwd: ctx.universeRoot,
          configDir: ctx.universeRoot, featurePrompt: 'PRIVATE TASK CONTENT',
          maxWaitSec: 1, maxHardWaitSec: 1, pollMs: 1, activityGraceSec: 100,
          childTabEmitter: emitter, ptyAvailable: () => true,
          spawn: (() => {
            if (outcome === 'spawn-error') throw new Error('Synthetic spawn failure');
            return { id: 'synthetic-child', write: () => {}, renderScreen: async () => 'working',
              renderScreenPng: async () => null, snapshot: () => 'working', drainDelta: () => '',
              isAlive: () => reads++ < 2, exitCode: outcome === 'success' ? 0 : 1, kill: () => {} };
          }) as never });
        if (outcome === 'spawn-error') await assert.rejects(run, /Synthetic spawn failure/);
        else await run;
        await emitter.flush();
        // Emitter transport is fail-soft, so assert its observable effects outside the transport too.
        assert.deepEqual(actions, outcome === 'spawn-error' ? [] : ['start', 'end']);
        assert.equal(journal.tabs.length, outcome === 'spawn-error' ? 0 : 1);
        assert.equal(notices.length, outcome === 'spawn-error' ? 0 : 1);
        assert.equal(JSON.stringify(journal).includes('PRIVATE TASK CONTENT'), false);
        if (outcome !== 'spawn-error') {
          assert.equal(notices[0]!.includes(outcome === 'success' ? 'done:' : 'FAILED:'), true);
          for (const timer of timers) timer();
          assert.equal(journal.tabs.length, 0, 'Terminal tab is reclaimed by the existing close policy');
        }
        ctx.recorder.event('harness-local-tab', { outcome, actions, notices });
      }
      // No process creation semantics changed: setsid, double-fork, sync-busy, reaper,
      // Windows and inherited-fd edges are n/a; the scene replaces only the PTY device.
      return { ok: true };
    } finally {
      if (previous === undefined) delete process.env.ELANOUS_STATE_DIR;
      else process.env.ELANOUS_STATE_DIR = previous;
    }
  },
}];
