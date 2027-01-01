import { fanout, fanoutCard, type FanoutTarget } from '../../../land-graph/win-scenario-fanout.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const sentence = 'Run this sentence on ten made-up Windows targets across three carriers';
const carriers = ['mac-a', 'mac-b', 'mac-c'] as const;
const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

type Harness = {
  targets: FanoutTarget[];
  started: string[];
  restored: string[];
  stopped: string[];
  active: number;
  maxActive: number;
  byCarrier: Record<string, number>;
  maxByCarrier: Record<string, number>;
};

function targetHarness(hangAt?: number, restoreFailure?: boolean): Harness {
  const state: Harness = { targets: [], started: [], restored: [], stopped: [], active: 0, maxActive: 0, byCarrier: {}, maxByCarrier: {} };
  for (let n = 1; n <= 10; n += 1) {
    const carrier = carriers[(n - 1) % carriers.length]!;
    const target = `pc-${String(n).padStart(2, '0')}`;
    state.targets.push({
      target, kind: 'ledger', carrier,
      run: async signal => {
        state.started.push(target);
        state.active += 1;
        state.byCarrier[carrier] = (state.byCarrier[carrier] ?? 0) + 1;
        state.maxByCarrier[carrier] = Math.max(state.maxByCarrier[carrier] ?? 0, state.byCarrier[carrier]);
        state.maxActive = Math.max(state.maxActive, state.active);
        try {
          if (n === hangAt) await new Promise<void>(resolve => signal?.addEventListener('abort', () => resolve(), { once: true }));
          else await wait(2);
          return { result: 'pass' };
        } finally {
          state.active -= 1;
          state.byCarrier[carrier] -= 1;
        }
      },
      stop: async () => { state.stopped.push(target); },
      restore: async () => {
        state.restored.push(target);
        return { ok: !(restoreFailure && n === 1), state: restoreFailure && n === 1 ? 'running' : 'stopped' };
      },
      ...(n === hangAt ? { timeoutMs: 20 } : {}),
    });
  }
  return state;
}

const observed = (value: unknown) => JSON.stringify(value);
const failure = (expected: string, value: unknown, why: string) => simWorldFailure(`expected ${expected}; observed ${observed(value)}`, why);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WINGRID-SENTENCE-FANOUT-HAS-A-LIMIT',
  title: 'One sentence reaches Windows targets without choking a carrier',
  async run(ctx) {
    const all = targetHarness();
    const unrestricted = await fanout(all.targets);
    const maxCarrier = Math.max(...Object.values(all.maxByCarrier), 0);
    if (unrestricted.rows.length !== 10 || unrestricted.rows.some(row => row.result !== 'pass') || all.maxActive > 2 || maxCarrier > 2) {
      return failure('ten pass rows, global and carrier concurrency at most 2', { rows: unrestricted.rows, maxActive: all.maxActive, maxCarrier }, 'the policy throttle was exceeded or a target row was lost');
    }

    const stopped = targetHarness(4);
    const stop = new AbortController();
    const stoppedRun = fanout(stopped.targets, stop.signal);
    await wait(14);
    stop.abort();
    const stoppedBundle = await stoppedRun;
    const startedSet = new Set(stopped.started);
    const startedRows = stoppedBundle.rows.filter(row => startedSet.has(row.target));
    const queuedRows = stoppedBundle.rows.filter(row => !startedSet.has(row.target));
    if (stoppedBundle.rows.length !== 10 || queuedRows.length === 0 || queuedRows.some(row => row.result !== 'not started') || startedRows.some(row => !stopped.restored.includes(row.target))) {
      return failure('every started target restored and every queued target says not started after stop', { rows: stoppedBundle.rows, started: stopped.started, restored: stopped.restored }, 'stop did not leave a complete ordered receipt');
    }

    const hanging = targetHarness(1).targets[0]!;
    const timeout = await fanout([{ ...hanging, timeoutMs: 8 }]);
    if (timeout.rows[0]?.result !== 'did not answer') {
      return failure('the hanging target says did not answer', timeout.rows, 'a target timeout blocked or changed the final row');
    }

    const restoreFailure = targetHarness(undefined, true).targets[0]!;
    const restore = await fanout([restoreFailure]);
    if (restore.rows[0]?.result !== 'not-restored' || restore.rows[0].restore?.ok !== false) {
      return failure('a restore failure is pinned as not-restored', restore.rows, 'restore failure was reported as success');
    }

    const card = fanoutCard({ sentence, scene: 'WINGRID-SENTENCE-FANOUT-HAS-A-LIMIT', pr: 0, head: 'synthetic', result: stoppedBundle.result, rows: stoppedBundle.rows, at: new Date().toISOString() });
    if (!card.includes(sentence) || !card.includes('not started') || !card.includes('pc-01')) {
      return failure('the English/Korean card carries the same ordered facts', card, 'the fan-out card omitted a target fact');
    }
    ctx.recorder?.event('wingrid.sentence.fanout', {
      expectedLimit: 2, observedMaxActive: all.maxActive, observedMaxCarrier: maxCarrier,
      rows: stoppedBundle.rows.length, started: stopped.started, restored: stopped.restored,
      notStarted: queuedRows.map(row => row.target), timeout: timeout.rows[0]?.result,
      restoreFailure: restore.rows[0]?.result,
    });
    return { ok: true };
  },
}];
