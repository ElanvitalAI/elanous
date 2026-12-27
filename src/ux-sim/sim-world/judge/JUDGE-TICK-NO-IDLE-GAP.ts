import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runCoordinatorTickCli, type CoordinatorTickPorts } from '../../../loop-agent/tick-cli.js';
import { runLockedTick } from '../../../kit/tick-lock/locked-tick.js';
import { cardsDir, loadCards } from '../../../judge-butler/cards.js';
import type { ButlerPorts } from '../../../judge-butler/body.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { lintAgentDir } from '../../../loop-agent/v3/agent-yaml.js';
import { judgeButlerTickWith, type JudgeButlerTickIo } from '../../../loop-agent/v3/kind-runners.js';
import type { SimWorldScenario } from '../types.js';

/** The real judge tick over an empty board, in a process that started at `processStart`. */
function realTick(stateRoot: string, processStart: number, clock: () => number) {
  const compiled = lintAgentDir(cardsDir(), { triggersDir: join(cardsDir(), '..', '..', 'triggers') }).compiled!;
  const ports = { memory: fileMemory(stateRoot), merged: new Set<number>(), clockMs: clock, readCell: () => null, sign: () => {}, expireHolds: () => [],
    post: () => null, answerHand: () => null, escalateHand: () => null } as unknown as ButlerPorts;
  const io: JudgeButlerTickIo = {
    nowMs: clock, processStartMs: () => processStart, early: () => compiled.policies as Record<string, number>, compiled: () => compiled,
    lock: () => ({ held: false, release() {} }),
    liveContext: date => ({ stateRoot, ports, close() {}, inbox: null!, store: null!, view: { now: date, version: '0.4.25', cells: [], prFacts: new Map(), holds: [], blocks: [], hands: [] } }),
    cards: () => loadCards(), voiceLlm: () => null, phaseBegin: () => null, recovery: () => null, smart: async () => null, inboxPass: async () => null,
    beat: () => {}, liveWaitCells: async () => 0, journalRollup: async () => {}, l0: () => 'OP',
  };
  return judgeButlerTickWith(io)({ stateRoot, agentId: 'judge-butler' });
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'JUDGE-TICK-NO-IDLE-GAP',
  title: 'One pending judge wake starts as soon as the previous tick ends',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'tick');
    const home = join(root, 'loop-agents', 'judge-butler');
    const start = Date.parse('2026-01-01T00:00:00Z');
    let clock = start;
    let releaseTick!: () => void;
    let startedTick!: () => void;
    const started = new Promise<void>(resolve => { startedTick = resolve; });
    const hold = new Promise<void>(resolve => { releaseTick = resolve; });
    let wakeWaiter: (() => void) | undefined;
    const wake = () => { if (!wakeWaiter) throw new Error('No tick wake is waiting'); wakeWaiter(); };
    const printed: unknown[] = [];
    let entries = 0;
    const entryCount = () => entries;
    const ports = (processStart = clock): Partial<CoordinatorTickPorts> => ({
      stateRoot: root, now: new Date(clock), loadCard: () => null, staleSec: () => 1800,
      tickWaitClock: { now: () => new Date(clock), startedMs: clock, sleep: () => new Promise(resolve => { wakeWaiter = resolve; }) },
      mail: () => {}, setExitCode: () => {}, print: v => { printed.push(v); }, listedVoice: () => null,
      listedClock: () => ({ nowMs: clock, now: () => new Date(clock) }),
      listedCompiled: c => ({ ...c, elan: undefined, body: { entry: 'tick', terminal: ['done'],
        nodes: ([['tick', 'judge-butler.tick'], ['done', 'gate']] as const).map(([node_id, kind]) => ({ node_id, kind, optional: false })),
        edges: [{ from: 'tick', on: 'outcome', map: { ok: 'done' } }] } }),
      listedRunners: { 'judge-butler.tick': async () => {
        entries++;
        if (entries === 1) { startedTick(); await hold; }
        const real = await realTick(root, processStart, () => clock);
        return { ...real, summary: { ...real.summary as object, sequence: entries, startedMs: clock } };
      } },
    });
    const run = () => runCoordinatorTickCli({ id: 'judge-butler' }, ports());
    const first = run();
    await started;
    clock += 6 * 60_000;
    const pending = run();
    // Wait until the real lock path has registered its sleep.
    for (let i = 0; i < 100 && !wakeWaiter; i++) await new Promise(resolve => setTimeout(resolve, 0));
    if (!wakeWaiter) { releaseTick(); await first; await pending; return { ok: false, diff: 'The first wake did not wait for the held lock' }; }
    clock = start + 7 * 60_000;
    await Promise.all(Array.from({ length: 5 }, () => run()));
    clock = start + 9 * 60_000;
    await Promise.all(Array.from({ length: 4 }, () => run()));
    clock = start + 10 * 60_000;
    releaseTick();
    await first;
    wake();
    await pending;
    const record = JSON.parse(readFileSync(join(home, 'last-tick.json'), 'utf8'));
    const skipped = printed.filter(v => !!v && typeof v === 'object' && (v as { skipped?: string }).skipped === 'tick-running').length;
    ctx.recorder.event('judge-tick.wakes', { entries, skipped, record });
    if (entries !== 2 || skipped !== 9 || record.sequence !== 2 || record.startedMs !== clock)
      return { ok: false, diff: JSON.stringify({ entries, skipped, record }) };

    // A tick with no wake does not schedule another tick by itself.
    await run();
    const quiet = JSON.parse(readFileSync(join(home, 'last-tick.json'), 'utf8'));
    // The wait does not eat the judge's own time: it signs as long as a tick that never waited.
    const time = [record, quiet].map((r: { budget?: { tickSec?: number; signWindowSec?: number } }) => [r.budget?.tickSec, r.budget?.signWindowSec]);
    ctx.recorder.event('judge-tick.time', { waited: time[0], plain: time[1] });
    if (!(time[1]![1]! > 0) || JSON.stringify(time[0]) !== JSON.stringify(time[1])) return { ok: false, diff: `the tick that waited had less time: ${JSON.stringify(time)}` };
    clock += 10 * 60_000;
    if (entryCount() !== 3 || quiet.sequence !== 3) return { ok: false, diff: JSON.stringify({ entries, quiet }) };

    // A stuck lock: the wait ends after 1740 s (staleSec - margin), before the stale bound triggers.
    let releaseStuck!: () => void;
    const stuck = runLockedTick(home, () => new Promise<{ at: string }>(resolve => { releaseStuck = () => resolve({ at: 'held' }); }), () => new Date(clock));
    let alarm = 0, exit = 0;
    wakeWaiter = undefined;
    const limited = runCoordinatorTickCli({ id: 'judge-butler' }, { ...ports(),
      tickWaitClock: { now: () => new Date(clock), startedMs: clock - 1_735_000, sleep: () => new Promise(resolve => { wakeWaiter = resolve; }) },
      mail: () => { alarm++; }, setExitCode: n => { exit = n; },
    });
    for (let i = 0; i < 100 && !wakeWaiter; i++) await new Promise(resolve => setTimeout(resolve, 0));
    if (!wakeWaiter) { releaseStuck(); await stuck; await limited; return { ok: false, diff: 'The bounded wake did not wait' }; }
    clock += 5_000;
    wake();
    await limited;
    if (entryCount() !== 3 || alarm || exit) { releaseStuck(); await stuck; return { ok: false, diff: JSON.stringify({ entries, alarm, exit }) }; }
    clock += 1_801_000;
    await runCoordinatorTickCli({ id: 'judge-butler' }, { ...ports(), mail: () => { alarm++; }, setExitCode: n => { exit = n; } });
    releaseStuck();
    await stuck;
    ctx.recorder.event('judge-tick.stale', { entries, alarm, exit });
    if (entryCount() !== 3 || alarm !== 1 || exit !== 1) return { ok: false, diff: JSON.stringify({ entries, alarm, exit }) };

    // PROMISE-KEPT-JUDGE-TICK-NO-IDLE-GAP: 10-minute tick with wakes at minutes 2, 6, and 9 using shipped staleSec (no override).
    let releaseLong!: () => void;
    let startedLong!: () => void;
    const longStarted = new Promise<void>(resolve => { startedLong = resolve; });
    const longHold = new Promise<void>(resolve => { releaseLong = resolve; });
    const longBase = clock + 60_000;
    clock = longBase;
    wakeWaiter = undefined;
    let longFollowedAt = Infinity;
    const livePorts = (processStart = clock): Partial<CoordinatorTickPorts> => {
      const base = ports(processStart);
      delete (base as { staleSec?: unknown }).staleSec;
      return {
        ...base,
        listedRunners: { 'judge-butler.tick': async () => {
          entries++;
          if (entries === 4) { startedLong(); await longHold; }
          if (entries === 5) longFollowedAt = clock;
          const real = await realTick(root, processStart, () => clock);
          return { ...real, summary: { ...real.summary as object, sequence: entries, startedMs: clock } };
        } },
      };
    };
    const longTick = runCoordinatorTickCli({ id: 'judge-butler' }, livePorts());
    await longStarted;
    clock = longBase + 2 * 60_000;
    const wakeMin2 = runCoordinatorTickCli({ id: 'judge-butler' }, livePorts());
    for (let i = 0; i < 100 && !wakeWaiter; i++) await new Promise(resolve => setTimeout(resolve, 0));
    if (!wakeWaiter) { releaseLong(); await longTick; await wakeMin2; return { ok: false, diff: 'Minute 2 wake did not wait under live staleSec' }; }
    clock = longBase + 6 * 60_000;
    await runCoordinatorTickCli({ id: 'judge-butler' }, livePorts());
    clock = longBase + 9 * 60_000;
    await runCoordinatorTickCli({ id: 'judge-butler' }, livePorts());
    clock = longBase + 10 * 60_000;
    const longReleasedAt = clock;
    releaseLong();
    await longTick;
    clock += 1_000;
    wake();
    await wakeMin2;
    const gapMs = longFollowedAt - longReleasedAt;
    ctx.recorder.event('judge-tick.promise-min2-6-9', { entries: entryCount(), gapMs });
    if (entryCount() !== 5 || gapMs < 0 || gapMs > 10_000) return { ok: false, diff: JSON.stringify({ entries: entryCount(), gapMs }) };
    return { ok: true };
  },
}];
