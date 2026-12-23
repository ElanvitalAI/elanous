import { strict as assert } from 'node:assert';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createAgentEventEmitter } from '../../../agent-events/emit.js';
import { createChildTabs } from '../../../els/child-tabs.js';
import { createElsCore } from '../../../els/core.js';
import { emptyJournal } from '../../../els/space.js';
import { loadElanImplementPolicy, type CellView, type ElanImplementState, type PrView } from '../../../kit/elan-implement/index.js';
import { implementHome, runElanImplementTick, type ElanImplementWorld } from '../../../kit/elan-implement/live.js';
import { runHeadlessGoalLoopPty } from '../../../self-implement/headless-elanous-driver.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-M5-HARNESS-CHILD-LOCAL-TAB-PROOF',
  title: 'One harness child occupies one local tab and reports its terminal outcome',
  async run(ctx) {
    const previous = process.env.ELANOUS_STATE_DIR;
    const previousSource = process.env.ELANOUS_STATE_DIR_SOURCE;
    process.env.ELANOUS_STATE_DIR = ctx.universeRoot;
    process.env.ELANOUS_STATE_DIR_SOURCE = 'explicit';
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
        if (outcome === 'success') {
          const tab = journal.tabs[0]!;
          const pane = journal.panes.find(p => p.id === tab.focusPaneId);
          assert.equal(pane?.tabId, tab.id, 'U1: the locally stored tab contains the child pane');
          assert.equal(pane?.kind, 'harness-child', 'U1: the real child is local, not a remote pane');
        }
        assert.equal(notices.length, outcome === 'spawn-error' ? 0 : 1);
        assert.equal(JSON.stringify(journal).includes('PRIVATE TASK CONTENT'), false);
        if (outcome !== 'spawn-error') {
          assert.equal(notices[0]!.includes(outcome === 'success' ? 'done:' : 'FAILED:'), true);
          for (const timer of timers) timer();
          assert.equal(journal.tabs.length, 0, 'Terminal tab is reclaimed by the existing close policy');
        }
        ctx.recorder.event('harness-local-tab', { outcome, actions, notices });
      }

      // Row E1: use a capsule when the main thread is exclusive, and switch bodies after two failures on the same body.
      const policy = loadElanImplementPolicy();
      const t0 = Date.parse('2026-12-22T00:00:00Z');
      const head = 'a'.repeat(40);
      const staleAt = new Date(t0 - 40 * 60_000).toISOString();
      const cells = new Map<string, CellView>([
        ['LAND-REPAIR-49733', { id: 'LAND-REPAIR-49733', status: 'yellow', updatedAt: staleAt }],
        ['LAND-REPAIR-49734', { id: 'LAND-REPAIR-49734', status: 'yellow', updatedAt: staleAt }],
      ]);
      const prs = new Map<number, PrView>([
        [49733, { number: 49733, head, branch: 'fix/49733', title: 'fixture 49733' }],
        [49734, { number: 49734, head, branch: 'fix/49734', title: 'fixture 49734' }],
      ]);
      const implRoot = join(ctx.universeRoot, 'elan-implement');
      const home = implementHome(implRoot, 'DSP');
      mkdirSync(home, { recursive: true });
      const seedState: ElanImplementState = {
        leases: [{
          cell: 'LAND-REPAIR-49734', pr: 49734, kind: 'repair', body: 'harness-child', door: 'harness-child',
          run: '', startHead: head, startedAt: staleAt, n: 2, tried: ['main-thread'],
          failedBodies: ['harness-child', 'harness-child'], pending: true, quietTicks: 0,
        }],
        closed: [],
      };
      writeFileSync(join(home, 'state.json'), JSON.stringify(seedState));
      const bodyStarts: string[] = [];
      let implNow = t0;
      const implWorld: ElanImplementWorld = {
        now: () => new Date(implNow),
        board: () => ({ version: '9.9.9', cells: [...cells.values()] }),
        openPrs: () => prs,
        commitsSince: () => 0,
        weights: () => ({ codex: 10 }),
        doors: {
          'main-thread': {
            async start(t) { bodyStarts.push(`main-thread:${t.cell}:refused`); return { refused: 'exclusive: main thread busy' }; },
            async observe() { return { state: 'ended' }; },
            async stop() {},
          },
          'harness-child': {
            async start(t) { bodyStarts.push(`harness-child:${t.cell}`); return { run: `capsule:${t.cell}` }; },
            async observe() { return { state: 'working' }; },
            async stop() {},
          },
          subagent: {
            async start(t) { bodyStarts.push(`subagent:${t.cell}:${t.brain ?? ''}`); return { run: `subagent:${t.cell}` }; },
            async observe() { return { state: 'working' }; },
            async stop() {},
          },
        },
      };
      const tick1 = await runElanImplementTick(implRoot, 'DSP', implWorld, policy);
      assert.equal(tick1.status, 'ok');
      implNow += 5 * 60_000;
      const tick2 = await runElanImplementTick(implRoot, 'DSP', implWorld, policy);
      assert.equal(tick2.status, 'ok');
      assert.equal(bodyStarts.includes('main-thread:LAND-REPAIR-49733:refused'), true, 'exclusive main-thread refuses');
      assert.equal(bodyStarts.includes('harness-child:LAND-REPAIR-49733'), true, 'exclusive main-thread falls back to capsule');
      assert.equal(bodyStarts.includes('subagent:LAND-REPAIR-49734:codex'), true, 'two failures on same body switches away from harness-child');
      assert.equal(bodyStarts.includes('harness-child:LAND-REPAIR-49734'), false, 'body with two failures is not leased again');

      // Start with one active subagent, not a prewritten failure count. A prior
      // successful history makes this body preferable to the harness in its tier.
      const retryRoot = join(ctx.universeRoot, 'two-observed-failures');
      const retryHome = implementHome(retryRoot, 'DSP');
      mkdirSync(retryHome, { recursive: true });
      writeFileSync(join(retryHome, 'ledger.jsonl'), Array.from({ length: 4 }, () =>
        JSON.stringify({ at: new Date(t0).toISOString(), do: 'harvest', body: 'subagent' })).join('\n') + '\n');
      const retryCell = 'LAND-REPAIR-49734';
      const initial: ElanImplementState = { leases: [{ cell: retryCell, pr: 49734, kind: 'repair',
        body: 'subagent', door: 'subagent', brain: 'codex', run: 'first-run', startHead: head,
        startedAt: staleAt, n: 1, tried: ['main-thread', 'subagent:codex'], quietTicks: 0 }], closed: [] };
      writeFileSync(join(retryHome, 'state.json'), JSON.stringify(initial));
      const retryStarts: string[] = [];
      const retryWorld: ElanImplementWorld = { ...implWorld,
        board: () => ({ version: '9.9.9', cells: [cells.get(retryCell)!] }),
        weights: () => ({ codex: 10, agy: 9, claude: 8 }),
        doors: { ...implWorld.doors,
          subagent: { async start(t) { retryStarts.push(`subagent:${t.brain}`); return { run: 'second-run' }; },
            async observe() { return { state: 'ended' }; }, async stop() {} },
          'harness-child': { async start() { retryStarts.push('harness-child'); return { run: 'third-run' }; },
            async observe() { return { state: 'working' }; }, async stop() {} },
        } };
      const firstFailure = await runElanImplementTick(retryRoot, 'DSP', retryWorld, policy);
      assert.equal(firstFailure.status, 'ok');
      assert.deepEqual(retryStarts, ['subagent:agy'], 'E1: one failure still allows a different brain on the same body');
      assert.deepEqual(firstFailure.state.leases[0]?.failedBodies, ['subagent']);
      implNow += 60_000;
      const secondFailure = await runElanImplementTick(retryRoot, 'DSP', retryWorld, policy);
      assert.equal(secondFailure.status, 'ok');
      assert.deepEqual(retryStarts, ['subagent:agy', 'harness-child'], 'E1: two observed failures switch bodies');
      assert.deepEqual(secondFailure.state.leases[0]?.failedBodies, ['subagent', 'subagent']);
      assert.equal(secondFailure.state.leases[0]?.body, 'harness-child');

      // No process creation semantics changed: setsid, double-fork, sync-busy, reaper,
      // Windows and inherited-fd edges are n/a; the scene replaces only the PTY device.
      return { ok: true };
    } finally {
      if (previous === undefined) delete process.env.ELANOUS_STATE_DIR;
      else process.env.ELANOUS_STATE_DIR = previous;
      if (previousSource === undefined) delete process.env.ELANOUS_STATE_DIR_SOURCE;
      else process.env.ELANOUS_STATE_DIR_SOURCE = previousSource;
    }
  },
}];
