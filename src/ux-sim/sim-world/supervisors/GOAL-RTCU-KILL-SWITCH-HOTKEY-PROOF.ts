import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { lineHelper, startHandSession, type HandSession } from '../../../../apps/desktop/src/computer-use-engine.js';
import { createNativeComputerUseHost } from '../../../graph-runner/capability-providers/computer-use-host-native.js';
import { engineOptions, fakeHand, replayBrain, settle } from '../desktop/rtcu-native-input-engine.js';
import { fakeBrain } from '../graph/rtcu-capability-adapter.js';
import type { SimWorldScenario } from '../types.js';

// U1: synthetic native-helper event at the actual JSON-line input entry, real engine/host cancellation.
// Process lifecycle edges (setsid, double-fork, sync-busy, reaper, Windows process trees, inherited-fd):
// n/a: this controls cooperative native input in one desktop process, not descendant process termination.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-RTCU-KILL-SWITCH-HOTKEY-PROOF',
  title: 'Human stop keys cancel every active native hand within one second',
  async run(ctx) {
    const sessions: HandSession[] = [];
    const brains: ReturnType<typeof replayBrain>[] = [];
    const held = new Set<number>();
    const aborted = new Set<number>();
    const applied: string[] = [];
    const stops: unknown[] = [];
    let finishRelease!: () => void;
    const slowRelease = new Promise<void>(resolve => { finishRelease = resolve; });
    const stdout = new PassThrough();
    const stdin = new PassThrough();
    // Only the helper pipe is synthetic. JSON decoding and dispatch are production code.
    lineHelper(ctx.seed === 1 ? 'windows' : 'macos', { stdin, stdout, kill() {}, on() {} });
    const graphBrain = fakeBrain();
    const graphRun = new AbortController();
    const graphHost = createNativeComputerUseHost({ gateway: graphBrain.host.gateway, policy: graphBrain.host.policy,
      brain: graphBrain.host.bind, ledger: { append() {} }, backend: {
        platform: 'synthetic',
        async apply(_cmd, signal) {
          held.add(2);
          await new Promise<void>(resolve => signal.addEventListener('abort', () => { aborted.add(2); resolve(); }, { once: true }));
          return { applied: false, started: false };
        },
        async release() { held.delete(2); return []; },
      } });
    const graph = await graphHost.bind({ data: { mode: 'dry-run' } }, graphRun.signal);
    let graphJob: Promise<unknown> | undefined;
    try {
      for (const index of [0, 1]) {
        const brain = replayBrain();
        brains.push(brain);
        const hand = fakeHand([0, 0, 640, 480]);
        const started = await startHandSession(engineOptions({ helper: hand.helper, brain: brain.link, backend: {
          name: 'synthetic-input',
          async apply(cmd, signal) {
            applied.push(String(cmd.cmd_id));
            held.add(index);
            await new Promise<void>(resolve => signal.addEventListener('abort', () => { aborted.add(index); resolve(); }, { once: true }));
            return { ok: false, error: 'stopped' };
          },
          async release() {
            held.delete(index);
            if (index === 0) await slowRelease;
            return ['held-key'];
          },
        } }, { mode: 'background', executionGate: () => ({ open: true, reason: 'synthetic backend' }),
          permissions: () => ({ uia: true, input: true }),
          record: (event, data) => { if (event === 'hand.stop') stops.push(data); } }));
        assert(started.ok);
        sessions.push(started.session);
        brain.play('computer.commands', { cmds: [
          { cmd_id: `active-${index}`, line: 'keydown Shift' },
          { cmd_id: `queued-${index}`, line: 'click 10 10' },
        ] });
      }
      graphJob = graph.execute({ cmd_id: 'graph-active', line: 'click 10 10' }, graphRun.signal).catch(() => {});
      await settle();
      assert.equal(held.size, 3, 'all hands must be active before injecting the hotkey');
      const start = performance.now();
      stdout.write(JSON.stringify({ event: 'stop', via: ctx.seed === 1 ? 'hotkey' : 'escape-twice' }) + '\n');
      // Abort and release initiation must happen in the event turn, even with one stalled release reply.
      assert.equal(aborted.size, 3);
      assert.equal(held.size, 0);
      assert(sessions.every(session => session.state.stopped && session.state.pending.length === 0));
      const elapsedMs = performance.now() - start;
      assert(elapsedMs <= 1000, `hands stopped in ${elapsedMs}ms`);
      finishRelease();
      await settle();
      assert.equal(stops.length, 2);
      assert.deepEqual(applied, ['active-0', 'active-1']);
      for (const brain of brains) brain.play('computer.commands', { cmds: [{ cmd_id: 'late', line: 'click 10 10' }] });
      await assert.rejects(graph.execute({ cmd_id: 'late', line: 'click 10 10' }, graphRun.signal));
      await settle();
      assert.deepEqual(applied, ['active-0', 'active-1'], 'stopped hands cannot resume from queued or later commands');
      ctx.recorder.event('rtcu.hotkey.stopped', { elapsedMs, hands: aborted.size, held: held.size, seed: ctx.seed });
      return { ok: true };
    } finally {
      finishRelease();
      graphRun.abort();
      for (const session of sessions) await session.stop('tray');
      for (const brain of brains) brain.drop();
      await graphJob;
      await graph.close();
      stdout.end(); stdin.end();
    }
  },
}];
