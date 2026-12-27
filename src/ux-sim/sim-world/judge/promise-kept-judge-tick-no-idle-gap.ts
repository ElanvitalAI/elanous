// PROMISE-KEPT-JUDGE-TICK-NO-IDLE-GAP — Judge wakes during a running tick coalesce into one tick within 10s of lock release
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runCoordinatorTickCli, type CoordinatorTickPorts } from '../../../loop-agent/tick-cli.js';
import { cardsDir, loadCards } from '../../../judge-butler/cards.js';
import type { ButlerPorts } from '../../../judge-butler/body.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { lintAgentDir } from '../../../loop-agent/v3/agent-yaml.js';
import { judgeButlerTickWith, type JudgeButlerTickIo } from '../../../loop-agent/v3/kind-runners.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

function realTick(stateRoot: string, processStart: number, clock: () => number) {
  const compiled = lintAgentDir(cardsDir(), { triggersDir: join(cardsDir(), '..', '..', 'triggers') }).compiled!;
  const ports = {
    memory: fileMemory(stateRoot), merged: new Set<number>(), clockMs: clock, readCell: () => null, sign: () => {},
    expireHolds: () => [], post: () => null, answerHand: () => null, escalateHand: () => null,
  } as unknown as ButlerPorts;
  const io: JudgeButlerTickIo = {
    nowMs: clock, processStartMs: () => processStart, early: () => compiled.policies as Record<string, number>, compiled: () => compiled,
    lock: () => ({ held: false, release() {} }),
    liveContext: date => ({ stateRoot, ports, close() {}, inbox: null!, store: null!, view: { now: date, version: '0.4.25', cells: [], prFacts: new Map(), holds: [], blocks: [], hands: [] } }),
    cards: () => loadCards(), voiceLlm: () => null, phaseBegin: () => null, recovery: () => null, smart: async () => null, inboxPass: async () => null,
    beat: () => {}, liveWaitCells: async () => 0, journalRollup: async () => {}, l0: () => 'OP',
  };
  return judgeButlerTickWith(io)({ stateRoot, agentId: 'judge-butler' });
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'PROMISE-KEPT-JUDGE-TICK-NO-IDLE-GAP',
    title: 'Judge wakes during a running tick coalesce into one tick within 10s of lock release',
    async run(ctx) {
      const root = join(ctx.universeRoot, 'promise-kept-tick');
      const home = join(root, 'loop-agents', 'judge-butler');
      const start = Date.parse('2026-01-01T00:00:00Z');
      let clock = start;
      let releaseTick!: () => void;
      let startedTick!: () => void;
      let started = new Promise<void>(resolve => { startedTick = resolve; });
      let hold = new Promise<void>(resolve => { releaseTick = resolve; });
      let wakeWaiter: (() => void) | undefined;
      const wake = () => { if (!wakeWaiter) throw new Error('No tick wake is waiting'); const w = wakeWaiter; wakeWaiter = undefined; w(); };
      const sleepDelays: number[] = [];
      const printed: unknown[] = [];
      let entries = 0;
      const entryCount = () => entries;
      const startedTimes: number[] = [];

      // Exercise the shipped entry WITHOUT stubbing staleSec so live policy resolution is tested.
      const ports = (processStart = clock): Partial<CoordinatorTickPorts> => ({
        stateRoot: root,
        now: new Date(clock),
        loadCard: () => null,
        tickWaitClock: {
          now: () => new Date(clock),
          startedMs: processStart,
          sleep: (ms) => { sleepDelays.push(ms); return new Promise(resolve => { wakeWaiter = resolve; }); },
        },
        mail: () => {},
        setExitCode: () => {},
        print: v => { printed.push(v); },
        listedVoice: () => null,
        listedClock: () => ({ nowMs: clock, now: () => new Date(clock) }),
        listedCompiled: c => ({
          ...c,
          elan: undefined,
          body: {
            entry: 'tick',
            terminal: ['done'],
            nodes: ([['tick', 'judge-butler.tick'], ['done', 'gate']] as const).map(([node_id, kind]) => ({ node_id, kind, optional: false })),
            edges: [{ from: 'tick', on: 'outcome', map: { ok: 'done' } }],
          },
        }),
        listedRunners: {
          'judge-butler.tick': async () => {
            entries++;
            startedTimes.push(clock);
            if (entries === 1 || entries === 3) {
              startedTick();
              await hold;
            }
            const real = await realTick(root, processStart, () => clock);
            return { ...real, summary: { ...(real.summary as object), sequence: entries, startedMs: clock } };
          },
        },
      });
      const run = () => runCoordinatorTickCli({ id: 'judge-butler' }, ports());

      // Case 1 (U1): 10-minute tick with wakes at minutes 2, 6, and 9 -> coalesces into 1 following tick within 10s of release.
      const first = run();
      await started;

      clock = start + 2 * 60_000;
      const pendingMin2 = run();
      for (let i = 0; i < 100 && !wakeWaiter; i++) await new Promise(resolve => setTimeout(resolve, 0));
      if (!wakeWaiter) {
        releaseTick();
        await first;
        await pendingMin2;
        return simWorldFailure('wake at minute 2 did not wait for held lock', 'minute 2 wake skipped immediately instead of waiting');
      }

      clock = start + 6 * 60_000;
      await run();
      clock = start + 9 * 60_000;
      await run();

      clock = start + 10 * 60_000;
      const releasedAt = clock;
      releaseTick();
      await first;
      // Simulate the waiter polling shortly after lock release (1s <= 10s).
      clock += 1_000;
      wake();
      await pendingMin2;

      if (sleepDelays.some(ms => !Number.isFinite(ms) || ms <= 0 || ms > 10_000)) {
        return simWorldFailure('waiter retry must be scheduled within 10 seconds', `expected sleep in (0, 10000] ms, observed ${JSON.stringify(sleepDelays)}`);
      }

      const record1 = JSON.parse(readFileSync(join(home, 'last-tick.json'), 'utf8'));
      const skipped1 = printed.filter(v => !!v && typeof v === 'object' && (v as { skipped?: string }).skipped === 'tick-running').length;
      const gapMs1 = (startedTimes[1] ?? Infinity) - releasedAt;
      ctx.recorder.event('promise-kept.min2-6-9', { entries: entryCount(), skipped: skipped1, gapMs: gapMs1, sequence: record1.sequence });
      if (entryCount() !== 2 || skipped1 !== 2 || gapMs1 < 0 || gapMs1 > 10_000 || record1.sequence !== 2) {
        return simWorldFailure('coalesced tick did not start within 10s after 10m tick with wakes at 2, 6, 9m', JSON.stringify({ entries: entryCount(), skipped1, gapMs1, record1 }));
      }

      // Case 2 (C1): 10-minute tick with ONLY a wake at minute 2 (no later wake) must not expire at minute 7.
      started = new Promise<void>(resolve => { startedTick = resolve; });
      hold = new Promise<void>(resolve => { releaseTick = resolve; });
      const base2 = clock + 60_000;
      clock = base2;
      const third = run();
      await started;

      clock = base2 + 2 * 60_000;
      const soleWakeMin2 = run();
      for (let i = 0; i < 100 && !wakeWaiter; i++) await new Promise(resolve => setTimeout(resolve, 0));
      if (!wakeWaiter) {
        releaseTick();
        await third;
        await soleWakeMin2;
        return simWorldFailure('sole wake at minute 2 did not wait for held lock', 'sole minute 2 wake skipped');
      }

      // Advance past minute 7 (old 300s cap) and wake the sleep loop at minute 7, then release at minute 10.
      clock = base2 + 7 * 60_000;
      wake();
      for (let i = 0; i < 100 && !wakeWaiter; i++) await new Promise(resolve => setTimeout(resolve, 0));
      if (!wakeWaiter) {
        releaseTick();
        await third;
        await soleWakeMin2;
        return simWorldFailure('wake at minute 2 expired at minute 7 while tick still held lock', 'minute 2 wake expired before minute 10 release');
      }

      clock = base2 + 10 * 60_000;
      const releasedAt2 = clock;
      releaseTick();
      await third;
      clock += 1_000;
      wake();
      await soleWakeMin2;

      if (sleepDelays.some(ms => !Number.isFinite(ms) || ms <= 0 || ms > 10_000)) {
        return simWorldFailure('sole waiter retry must be scheduled within 10 seconds', `expected sleep in (0, 10000] ms, observed ${JSON.stringify(sleepDelays)}`);
      }

      const gapMs2 = (startedTimes[3] ?? Infinity) - releasedAt2;
      ctx.recorder.event('promise-kept.sole-min2', { entries: entryCount(), gapMs: gapMs2 });
      if (entryCount() !== 4 || gapMs2 < 0 || gapMs2 > 10_000) {
        return simWorldFailure('sole minute-2 wake did not start following tick within 10s of release', JSON.stringify({ entries: entryCount(), gapMs2 }));
      }

      ctx.recorder.event('simkit.metric', { tasks: 2, completed: 2, hints: 0, calls: entryCount() });
      return { ok: true };
    },
  },
];
